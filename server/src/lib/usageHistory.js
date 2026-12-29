// What this node used, kept by the hour for the history of Observability > Resources > Compute, Memory and
// Network : every minute, the average of the samples taken in it (lib/resources.js) and the requests
// counted since the last one (lib/requestCounts.js) are added to the hour's rows. What the database did not
// take is tried again with the next minute's : the requests are added up until then, a minute of the
// processor is lost.
//
// Nothing is kept while the observability pages are switched off (SHOW_OBSERVABILITY, read every time) :
// what was used meanwhile is not made up for afterwards. What was kept before still goes at its age.
import appConfig from '../../config/app.config.js';
import logger from './logger.js';
import helpers from './common.js';
import { nodeId } from './role.js';
import { samplesSince } from './resources.js';
import { giveBackRequests, takeRequests } from './requestCounts.js';
import UsageHour, { MAX_NAMES } from '../models/usageHour.model.js';

const MINUTE_MS = 60 * 1000;
const PRUNE_MS = 24 * 60 * MINUTE_MS;
// the days a page may ask for
const MAX_DAYS = 92;

// ─── keeping ─────────────────────────────────────────────────────────────────

/**
 * The average of some samples.
 *
 * Args:
 *   samples (object[]): { cpu, memory, appMemory } each, in percent.
 *
 * Returns:
 *   object|null: the same, null without a sample.
 */
export function averageOf(samples) {
  if (!samples.length) return null;
  const of = (key) => samples.reduce((sum, s) => sum + s[key], 0) / samples.length;
  return { cpu: of('cpu'), memory: of('memory'), appMemory: of('appMemory') };
}

// one after the other : the requests taken by one are not another's
let writing = Promise.resolve();
/**
 * Writes the requests counted since the last time ; the observability switched off, forgets them.
 *
 * Returns:
 *   Promise<void>: settles once they are kept.
 *
 * Raises:
 *   Error: the database refused ; they are counted again with the next ones.
 */
export function keepRequests() {
  const write = writing.then(async () => {
    const counts = takeRequests();
    if (appConfig.showObservability === false) return;
    try {
      await UsageHour.addRequests(nodeId, counts);
    } catch (err) {
      giveBackRequests(counts);
      throw err;
    }
  });
  writing = write.catch(() => {});
  return write;
}

let timer = null;
/**
 * Keeps this node's use, once per process ; first a minute after the start, once the tables are there.
 */
export function startUsageHistory() {
  if (timer) return;
  let since = Date.now();
  let prunedAt = 0;
  const tick = async () => {
    const at = Date.now();
    const minute = averageOf(samplesSince(since));
    // (the hour it was in : the one it began in)
    const began = since;
    since = at;
    try {
      if (minute && appConfig.showObservability !== false) await UsageHour.addMinute(nodeId, { at: began, ...minute });
      await keepRequests();
      if (at - prunedAt > PRUNE_MS) {
        await UsageHour.prune();
        prunedAt = at;
      }
    } catch (err) {
      logger.debug(`The server's use could not be kept: ${helpers.getError(err)}`);
    }
    timer = setTimeout(tick, MINUTE_MS);
    timer.unref?.();
  };
  timer = setTimeout(tick, MINUTE_MS);
  timer.unref?.();
}

// ─── reading ─────────────────────────────────────────────────────────────────

/**
 * The moment a page reads from : the one asked for, MAX_DAYS ago at most and without one.
 *
 * Args:
 *   from (string|undefined): the moment, ISO (checked by the controller).
 *
 * Returns:
 *   Date: the moment.
 */
function since(from) {
  const first = Date.now() - MAX_DAYS * 24 * 60 * MINUTE_MS;
  return new Date(Math.max(from ? Date.parse(from) : first, first));
}

/**
 * The processor and the memory of every node by the hour.
 *
 * Args:
 *   from (string|undefined): the first hour's start, ISO.
 *
 * Returns:
 *   Promise<object>: { hours } (UsageHour.listResources).
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeResourceHours(from) {
  return { hours: await UsageHour.listResources(since(from)) };
}

/**
 * The requests of every node by the hour, this one's up to now.
 *
 * Args:
 *   from (string|undefined): the first hour's start, ISO.
 *
 * Returns:
 *   Promise<object>: { hours } (UsageHour.listRequests).
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeRequestHours(from) {
  await keepRequests();
  return { hours: await UsageHour.listRequests(since(from)) };
}

/**
 * The paths and the hosts requested in a period.
 *
 * Args:
 *   from (string|undefined): its start, ISO.
 *   to (string|undefined): its end, ISO ; now without one.
 *
 * Returns:
 *   Promise<object>: { from (as asked : whose they are), more (whether these are the last ones only),
 *     names (UsageHour.listNames) }.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeRequestNames(from, to) {
  await keepRequests();
  const names = await UsageHour.listNames(since(from), to ? new Date(to) : new Date());
  return { from: from || null, more: names.length === MAX_NAMES, names };
}

export default { startUsageHistory, describeResourceHours, describeRequestHours, describeRequestNames };
