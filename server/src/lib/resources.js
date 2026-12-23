// What the server uses of its machine : processor, memory and disk, for the Resources page (Observability >
// Dashboards, GET /api/v2/system/resources) and the Status page's disk check.
//
// The processor's use is what it did between two moments, so it is measured all the time : every
// SAMPLE_MS a sample of the processor and the memory, those of the last HISTORY_MS kept in memory. The
// page has its last minutes as soon as it opens, and any number of pages read them at no cost. Its
// Refresh button asks for one more, at once.
//
// Whose use it is : in a container with limits of its own (docker --memory and --cpus, a kubernetes
// pod's limits), the container's, against those limits. Without them the machine's, as its containers
// share it. Each process measures its own machine : with several app nodes, the one that answers.
import os from 'os';
import path from 'path';
import { promises as fs } from 'fs';
import appConfig from '../../config/app.config.js';
import logger from './logger.js';

export const SAMPLE_MS = 5000;
export const HISTORY_MS = 10 * 60 * 1000;
// two samples closer than this say too little of the processor : the last one still holds
export const MIN_GAP_MS = 1000;
const CGROUP = '/sys/fs/cgroup';

const history = [];
let last = null;
let timer = null;
// the sample being taken : asked for meanwhile, it is that one
let sampling = null;

/**
 * A file of the container's control group.
 *
 * Args:
 *   name (string): the file (cpu.max, memory.current ...).
 *
 * Returns:
 *   Promise<string|null>: its text ; null outside a container, or with the older control groups.
 */
async function cgroupFile(name) {
  try {
    return (await fs.readFile(path.join(CGROUP, name), 'utf8')).trim();
  } catch {
    return null;
  }
}

/**
 * A counter of a control group's list of them ("usage_usec 1234", one a line).
 *
 * Args:
 *   text (string|null): the file's text.
 *   key (string): the counter.
 *
 * Returns:
 *   number|null: its value ; null without it.
 */
export function counterOf(text, key) {
  const line = String(text || '').split('\n').find((l) => l.startsWith(`${key} `));
  const value = line ? Number(line.slice(key.length + 1)) : NaN;
  return Number.isFinite(value) ? value : null;
}

/**
 * The processors a container is limited to.
 *
 * Args:
 *   text (string|null): its cpu.max : "<quota> <period>", the quota "max" without a limit.
 *   machine (number): the machine's processors.
 *
 * Returns:
 *   number|null: how many (0.5 for half of one) ; null without a limit under the machine's.
 */
export function cpuLimit(text, machine) {
  const [quota, period] = String(text || '').split(/\s+/).map(Number);
  if (!(quota > 0) || !(period > 0)) return null;
  const cores = quota / period;
  return cores < machine ? cores : null;
}

/**
 * The share used, as a percentage between 0 and 100, to a tenth.
 *
 * Args:
 *   used (number): what is used.
 *   total (number): of how much.
 *
 * Returns:
 *   number: the percentage ; 0 of nothing.
 */
export function percentOf(used, total) {
  if (!(total > 0)) return 0;
  return Math.round(Math.min(100, Math.max(0, (used / total) * 100)) * 10) / 10;
}

/**
 * The processor's counters now : how long it worked, and could have, since the machine started.
 *
 * Returns:
 *   Promise<object>: { busy, total, cores, limited } : busy and total in milliseconds of one processor.
 */
async function readCpu() {
  const cpus = os.cpus();
  const cores = cpuLimit(await cgroupFile('cpu.max'), cpus.length);
  const used = cores ? counterOf(await cgroupFile('cpu.stat'), 'usage_usec') : null;
  if (used !== null) return { busy: used / 1000, total: performance.now() * cores, cores, limited: true };
  let busy = 0;
  let total = 0;
  for (const { times } of cpus) {
    const all = Object.values(times).reduce((sum, ms) => sum + ms, 0);
    total += all;
    busy += all - times.idle;
  }
  return { busy, total, cores: cpus.length, limited: false };
}

/**
 * The memory used now. What the system keeps files in to read them faster, and gives back when it is
 * asked for, is not counted as used.
 *
 * Returns:
 *   Promise<object>: { usedBytes, totalBytes, usedPercent, limited }.
 */
export async function readMemory() {
  const machine = os.totalmem();
  const limit = Number(await cgroupFile('memory.max'));
  if (limit > 0 && limit < machine) {
    const current = Number(await cgroupFile('memory.current'));
    const files = counterOf(await cgroupFile('memory.stat'), 'inactive_file') || 0;
    const used = Math.max(0, current - files);
    return { usedBytes: used, totalBytes: limit, usedPercent: percentOf(used, limit), limited: true };
  }
  const used = machine - os.freemem();
  return { usedBytes: used, totalBytes: machine, usedPercent: percentOf(used, machine), limited: false };
}

/**
 * The disk the app writes to : the one its data folder is on. Everything it writes is under it - the
 * backups, the logs, the uploads, the forms, the repositories.
 *
 * Returns:
 *   Promise<object|null>: { path, totalBytes, usedBytes, freeBytes, usedPercent } ; null when it cannot
 *     be read. What the app may not use (the space kept for root) counts as used.
 */
export async function readDisk() {
  // the backup folder is the biggest writer and is created at startup ; else the config's folder, which
  // always exists
  const folders = [appConfig.backupPath, appConfig.configPath && path.dirname(appConfig.configPath), process.cwd()];
  for (const dir of folders.filter(Boolean)) {
    try {
      const stat = await fs.statfs(dir);
      const totalBytes = stat.blocks * stat.bsize;
      const freeBytes = stat.bavail * stat.bsize;
      const usedBytes = totalBytes - freeBytes;
      return { path: dir, totalBytes, usedBytes, freeBytes, usedPercent: percentOf(usedBytes, totalBytes) };
    } catch {
      // try the next one
    }
  }
  return null;
}

/**
 * Takes a sample : the processor's use since the last one, and the memory's now. The first only
 * starts the count. None right after another, nor two at once.
 *
 * Returns:
 *   Promise<void>: done once the latest sample is in the history.
 */
export function sample() {
  if (last && performance.now() - last.at < MIN_GAP_MS) return Promise.resolve();
  sampling ||= measure().finally(() => {
    sampling = null;
  });
  return sampling;
}

/**
 * Measures the processor and the memory, and adds them to the history.
 */
async function measure() {
  const [cpu, memory] = await Promise.all([readCpu(), readMemory()]);
  // the container's limit changed meanwhile : its counts do not compare, the next sample's do
  if (last && last.limited === cpu.limited && last.cores === cpu.cores && cpu.total > last.total) {
    history.push({
      at: new Date().toISOString(),
      cpu: percentOf(cpu.busy - last.busy, cpu.total - last.total),
      memory: memory.usedPercent,
    });
    while (Date.now() - Date.parse(history[0].at) > HISTORY_MS) history.shift();
  }
  last = { ...cpu, at: performance.now() };
}

/**
 * Starts the samples, once per process.
 */
export function startResourceSamples() {
  if (timer) return;
  const tick = () => {
    sample()
      .catch((e) => logger.debug(`The server's resources could not be read: ${e.message || e}`))
      .finally(() => {
        timer = setTimeout(tick, SAMPLE_MS);
        timer.unref?.();
      });
  };
  timer = true;
  tick();
}

/**
 * What the server uses now, and its last minutes.
 *
 * Args:
 *   fresh (boolean): the processor measured again first (the page's Refresh), else as last sampled.
 *
 * Returns:
 *   Promise<object>: { everySeconds, cpu, memory, disk, history } : cpu { usedPercent, cores,
 *     limited }, its usedPercent null until the second sample ; memory as readMemory, disk as readDisk ;
 *     history the samples, the oldest first ({ at, cpu, memory }).
 */
export async function describeResources(fresh = false) {
  if (fresh) await sample();
  const [memory, disk] = await Promise.all([readMemory(), readDisk()]);
  return {
    everySeconds: SAMPLE_MS / 1000,
    cpu: {
      usedPercent: history.at(-1)?.cpu ?? null,
      cores: last?.cores ?? os.cpus().length,
      limited: last?.limited ?? false,
    },
    memory,
    disk,
    history: [...history],
  };
}
