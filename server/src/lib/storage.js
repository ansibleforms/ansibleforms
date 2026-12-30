// What each persistent folder holds, for the Storage page (Observability > Resources, GET
// /api/v2/system/storage) : the folders of the data folder (persistent/), and those the environment
// puts elsewhere (FORMS_FOLDER_PATH, LOG_PATH ...), with their size, their files and their disk.
//
// A folder is measured by walking it, which takes a while on a big or a remote one : a measure is kept
// for KEEP_MS, two asked for at once are one, and Refresh measures again.
import path from 'path';
import { fileURLToPath } from 'url';
import { promises as fs } from 'fs';
import appConfig from '../../config/app.config.js';
import ansibleConfig from '../../config/ansible.config.js';
import logConfig from '../../config/log.config.js';
import { percentOf, readDisk } from './resources.js';
import DiskUsage, { KEEP_DAYS } from '../models/diskUsage.model.js';
import helpers from './common.js';
import logger from './logger.js';

const PERSISTENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../persistent');
export const KEEP_MS = 5 * 60 * 1000;
// how often the disk is kept for its history, sooner after a failure ; the days the page shows
const HISTORY_MS = 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
// the folders less often : a big or a remote one takes a while to walk
const FOLDERS_MS = 6 * 60 * 60 * 1000;
export const HISTORY_DAYS = KEEP_DAYS;
// how many files are looked at together
const TOGETHER = 32;

/**
 * The folders the configuration names, wherever they are.
 *
 * Returns:
 *   string[]: their paths.
 */
function configured() {
  return [
    appConfig.formsFolderPath,
    appConfig.formsStagingPath,
    appConfig.formsBackupPath,
    appConfig.uploadPath,
    appConfig.varsFilesPath,
    appConfig.inventoryPath,
    appConfig.workflowsPath,
    appConfig.rolesPath,
    appConfig.categoriesPath,
    appConfig.constantsPath,
    appConfig.repoPath,
    appConfig.backupPath,
    ansibleConfig.path,
    logConfig.path,
  ].filter(Boolean);
}

/**
 * The persistent folders : each folder in the data folder, then the configured ones outside it. One
 * inside another is part of it, whichever comes first, and hidden ones are left out ; so is one that
 * holds the data folder, whose folders are listed one by one.
 *
 * Args:
 *   root (string): the data folder.
 *   others (string[]): the configured folders.
 *
 * Returns:
 *   Promise<object[]>: { name, path, real }, real where its links lead.
 */
export async function persistentFolders(root = PERSISTENT, others = configured()) {
  let found = [];
  const inside = (dir, of) => dir === of || dir.startsWith(of.endsWith(path.sep) ? of : of + path.sep);
  const data = await fs.realpath(root).catch(() => null);
  const add = async (dir) => {
    try {
      const real = await fs.realpath(dir);
      if (!(await fs.stat(real)).isDirectory() || found.some((f) => inside(real, f.real))) return;
      if (data && inside(data, real)) return;
      found = found.filter((f) => !inside(f.real, real));
      found.push({ name: path.basename(dir), path: dir, real });
    } catch {
      // not there (a folder is made when it is first used)
    }
  };
  const names = await fs.readdir(root).catch(() => []);
  for (const name of names.sort()) if (!name.startsWith('.') && name !== 'lost+found') await add(path.join(root, name));
  for (const dir of others) await add(path.resolve(dir));
  return found;
}

/**
 * Measures a folder and all in it. A link is not followed.
 *
 * Args:
 *   dir (string): the folder.
 *
 * Returns:
 *   Promise<object>: { bytes (on the disk, as du counts them), files, changedAt (its last changed file,
 *     ISO, or null), partial (a part of it could not be read) }.
 */
export async function measureFolder(dir) {
  const sum = { bytes: 0, files: 0, changedAt: null, partial: false };
  let newest = 0;
  const folders = [dir];
  while (folders.length) {
    const folder = folders.pop();
    let entries;
    try {
      entries = await fs.readdir(folder, { withFileTypes: true });
    } catch (err) {
      // one removed meanwhile is not missed
      if (err.code !== 'ENOENT') sum.partial = true;
      continue;
    }
    const files = [];
    for (const entry of entries) (entry.isDirectory() ? folders : files).push(path.join(folder, entry.name));
    for (let i = 0; i < files.length; i += TOGETHER) {
      const stats = await Promise.all(files.slice(i, i + TOGETHER).map((file) => fs.lstat(file).catch((err) => err)));
      for (const stat of stats) {
        if (stat instanceof Error) {
          if (stat.code !== 'ENOENT') sum.partial = true;
          continue;
        }
        sum.files += 1;
        sum.bytes += Number.isFinite(stat.blocks) ? stat.blocks * 512 : stat.size;
        newest = Math.max(newest, stat.mtimeMs);
      }
    }
  }
  if (newest) sum.changedAt = new Date(newest).toISOString();
  return sum;
}

let kept = null;
let measuring = null;

/**
 * Measures every persistent folder, one after the other.
 *
 * Returns:
 *   Promise<object>: { measuredAt, folders }.
 */
async function measure() {
  const folders = [];
  for (const { name, path: dir, real } of await persistentFolders()) {
    const size = await measureFolder(real);
    const disk = await fs.statfs(real).catch(() => null);
    folders.push({
      name,
      path: dir,
      ...size,
      diskBytes: disk ? disk.blocks * disk.bsize : null,
      freeBytes: disk ? disk.bavail * disk.bsize : null,
      diskPercent: disk ? percentOf(size.bytes, disk.blocks * disk.bsize) : null,
    });
  }
  folders.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  return { measuredAt: new Date().toISOString(), folders };
}

/**
 * The folders as last measured, or measured again ; two asked for at once are one.
 *
 * Args:
 *   keepMs (number): how old the last measure may be.
 *
 * Returns:
 *   Promise<object>: { measuredAt, folders }.
 */
async function measured(keepMs) {
  if (kept && Date.now() - Date.parse(kept.measuredAt) < keepMs) return kept;
  measuring ||= measure().finally(() => {
    measuring = null;
  });
  kept = await measuring;
  return kept;
}

// ─── the disk, day by day ────────────────────────────────────────────────────

let timer = null;
/**
 * Keeps how full the disk is and what the folders hold, every hour, once per process ; first a minute
 * after the start, once the tables are there. The folders are those last measured, FOLDERS_MS old at
 * most. Several nodes write the same day's row : they share the data folder, and so the disk. The
 * observability pages switched off (SHOW_OBSERVABILITY), nothing is measured nor kept, only the old days
 * go ; switched on again, a minute later at most.
 */
export function startDiskHistory() {
  if (timer) return;
  let prunedAt = 0;
  const tick = async () => {
    const on = appConfig.showObservability !== false;
    let next = on ? HISTORY_MS : RETRY_MS;
    try {
      if (on) {
        const disk = await readDisk();
        if (disk) await DiskUsage.keep(disk);
        const { folders } = await measured(FOLDERS_MS);
        await DiskUsage.keepFolders(folders);
      }
      if (Date.now() - prunedAt >= HISTORY_MS) {
        await DiskUsage.prune();
        prunedAt = Date.now();
      }
    } catch (err) {
      next = RETRY_MS;
      logger.debug(`The disk's usage could not be kept: ${helpers.getError(err)}`);
    }
    timer = setTimeout(tick, next);
    timer.unref?.();
  };
  timer = setTimeout(tick, RETRY_MS);
  timer.unref?.();
}

/**
 * What the Storage page says of the disk : as it is now, and its last days.
 *
 * Returns:
 *   Promise<object>: { disk (readDisk), history (DiskUsage.list, none when it cannot be read) }.
 */
async function describeDisk() {
  const [disk, history] = await Promise.all([
    readDisk(),
    DiskUsage.list(HISTORY_DAYS).catch((err) => {
      logger.warning(`The disk's history could not be read: ${helpers.getError(err)}`);
      return [];
    }),
  ]);
  return { disk, history };
}

/**
 * The persistent folders, the biggest first.
 *
 * Args:
 *   fresh (boolean): measured again (the page's Refresh), else as measured in the last KEEP_MS.
 *
 * Returns:
 *   Promise<object>: { disk (the one the app writes to, as readDisk, read each time), history (its last
 *     HISTORY_DAYS days : { day, totalBytes, usedBytes, folders }), measuredAt, folders: [{ name, path, bytes,
 *     files, changedAt, partial, diskBytes, freeBytes, diskPercent (its share of its disk) }] } ; a disk that cannot be read is null.
 */
export async function describeStorage(fresh = false) {
  const folders = await measured(fresh ? 0 : KEEP_MS);
  return { ...(await describeDisk()), ...folders };
}

export default { describeStorage, startDiskHistory };
