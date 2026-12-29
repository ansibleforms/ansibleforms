// What the runners and the builders did, kept by the hour for the history of Observability > Connections >
// Runners and Builders : the jobs are counted every SAMPLE_MS, and every minute what was counted in it and
// whether each one was connected are added to the hour's rows. Every controller node that serves the pages counts the same, from
// the database : a minute is kept once, the first node's (models/runnerHour.model.js).
//
// Nothing is kept while the observability pages are switched off (SHOW_OBSERVABILITY, read every time).
// What was kept before still goes at its age.
import appConfig from '../../config/app.config.js';
import logger from './logger.js';
import helpers from './common.js';
import { openJobs } from './capacity.js';
import { runnerStates } from './topology.js';
import RunnerHour from '../models/runnerHour.model.js';

const SAMPLE_MS = 15000;
const MINUTE_MS = 60 * 1000;
const PRUNE_MS = 24 * 60 * MINUTE_MS;
// the days a page may ask for
const MAX_DAYS = 92;

/**
 * What some samples come to for one runner, or for several together.
 *
 * Args:
 *   samples (object[]): { at, jobs : Map runner name -> { jobs, unclaimed } }, at least one.
 *   runners (object[]): { name, claims (it says which jobs it took) }.
 *
 * Returns:
 *   object: { running (the average), highest, highestAt (ms), waiting (the most) }.
 */
function measured(samples, runners) {
  const counts = samples.map(({ at, jobs }) => {
    const sum = { at: Date.parse(at), running: 0, waiting: 0 };
    for (const { name, claims } of runners) {
      const open = jobs.get(name) || { jobs: 0, unclaimed: 0 };
      // (as the page counts them : another product's all run)
      const waiting = claims ? open.unclaimed : 0;
      sum.waiting += waiting;
      sum.running += open.jobs - waiting;
    }
    return sum;
  });
  const top = counts.reduce((best, c) => (c.running > best.running ? c : best));
  return {
    running: counts.reduce((sum, c) => sum + c.running, 0) / counts.length,
    highest: top.running,
    highestAt: top.at,
    waiting: Math.max(...counts.map((c) => c.waiting)),
  };
}

/**
 * Keeps a minute : a row for each runner and builder turned on, or with jobs still on it, and one for all of
 * each kind.
 *
 * Args:
 *   samples (object[]): the jobs counted in it, { at, jobs (lib/capacity.js openJobs) }.
 *   at (number): its start, in milliseconds.
 *
 * Returns:
 *   Promise<void>: settles once it is kept.
 *
 * Raises:
 *   Error: the database refused.
 */
export async function keepMinute(samples, at) {
  if (!samples.length) return;
  const all = (await runnerStates()).filter((r) => r.enabled || samples.some((s) => s.jobs.has(r.name)));
  const rows = ['runners', 'builders'].flatMap((kind) => {
    const some = all.filter((r) => r.kind === kind);
    if (!some.length) return [];
    // together they have as many slots as each one's, when all are known
    const slots = some.every((r) => r.maxJobs) ? some.reduce((sum, r) => sum + r.maxJobs, 0) : null;
    return [
      { kind, runner: '', ...measured(samples, some), down: null, maxJobs: slots },
      ...some.map((r) => ({ kind, runner: r.name, ...measured(samples, [r]), down: r.down, maxJobs: r.maxJobs })),
    ];
  });
  await RunnerHour.addMinute(at, rows);
}

let timer = null;
/**
 * Keeps the runners' and the builders' use, once per process : counted from the start, first kept a minute
 * after it.
 */
export function startCapacityHistory() {
  if (timer) return;
  let samples = [];
  let keptAt = Date.now();
  let prunedAt = 0;
  const tick = async () => {
    const now = Date.now();
    try {
      if (appConfig.showObservability !== false) samples.push({ at: new Date(now).toISOString(), jobs: await openJobs() });
      if (now - keptAt >= MINUTE_MS) {
        const minute = samples;
        samples = [];
        keptAt = now;
        await keepMinute(minute, Math.floor(now / MINUTE_MS) * MINUTE_MS);
        if (now - prunedAt > PRUNE_MS) {
          await RunnerHour.prune();
          prunedAt = now;
        }
      }
    } catch (err) {
      logger.debug(`The runners' use could not be kept: ${helpers.getError(err)}`);
    }
    timer = setTimeout(tick, SAMPLE_MS);
    timer.unref?.();
  };
  timer = true;
  tick();
}

/**
 * The runners and the builders by the hour.
 *
 * Args:
 *   from (string|undefined): the first hour's start, ISO (checked by the controller) ; MAX_DAYS ago at most and
 *     without one.
 *
 * Returns:
 *   Promise<object>: { hours } (RunnerHour.list).
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeCapacityHours(from) {
  const first = Date.now() - MAX_DAYS * 24 * 60 * MINUTE_MS;
  return { hours: await RunnerHour.list(new Date(Math.max(from ? Date.parse(from) : first, first))) };
}

export default { startCapacityHistory, describeCapacityHours };
