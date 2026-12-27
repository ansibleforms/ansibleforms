// The instance at a glance (Observability > Overview > Summary, GET /api/v2/system/summary) : its jobs of
// today and what someone should look at. Each part is read where its own page reads it, and one that cannot be read is left out, the others still said.
import Job from "../models/job.model.js";
import Repository from "../models/repository.model.js";
import { describeTopology } from "./topology.js";
import { readDisk } from "./resources.js";
import { describeLatestFailures, keptSince } from "./insights.js";
import helpers from "./common.js";
import logger from "./logger.js";

const DAY_MS = 24 * 3600 * 1000;
// a day the clocks change has an hour more
const LONGEST_DAY_MS = 25 * 3600 * 1000;
// from how much used on the disk is said : as the Status page's check and the Storage page
export const DISK_HIGH = 85;

/**
 * When the user's day started : their browser says it, as the server does not know their timezone.
 *
 * Args:
 *   since (string|undefined): the date the page sent.
 *   now (number): the present, in milliseconds.
 *
 * Returns:
 *   Date: that date when it is within the last day, else 24 hours ago.
 */
export function dayStart(since, now = Date.now()) {
  const at = Date.parse(since);
  return new Date(at <= now && now - at <= LONGEST_DAY_MS ? at : now - DAY_MS);
}

/**
 * The day asked for by itself (the Jobs page's, another than today).
 *
 * Args:
 *   since (string|undefined): when it starts, as the page sent it.
 *   until (string|undefined): when it ends.
 *
 * Returns:
 *   object|null: { from, to } (Date) ; null without an end, or for more than a day.
 */
export function askedDay(since, until) {
  const [from, to] = [Date.parse(since), Date.parse(until)];
  return to > from && to - from <= LONGEST_DAY_MS ? { from: new Date(from), to: new Date(to) } : null;
}

/**
 * A part of the summary, null when it cannot be read.
 *
 * Args:
 *   name (string): the part, for the log.
 *   read (Promise): what reads it.
 *
 * Returns:
 *   Promise<any|null>: what was read.
 */
async function part(name, read) {
  try {
    return await read;
  } catch (err) {
    logger.warning(`Summary : ${name} could not be read: ${helpers.getError(err)}`);
    return null;
  }
}

/**
 * The instance at a glance.
 *
 * Args:
 *   user (object): the caller ; the jobs are those they may see.
 *   since (string|undefined): when their day started.
 *   until (string|undefined): when it ended, for another day than today : only its jobs are read.
 *
 * Returns:
 *   Promise<object>: { since, kept, today, jobs, failures, runners, repositories, disk } : kept, since
 *     when the jobs are kept (keptSince) ;
 *     today and jobs as Job.summary ; failures the last jobs that failed, of any day, and why
 *     (describeLatestFailures) ; runners { checking, down, pending }, down and pending the runners
 *     and builders ({ id, name, kind }) ; repositories { pull, push }, those whose last
 *     pull, and last push, failed ({ id, name }) ; disk { usedPercent, high } ; failures, runners,
 *     repositories and disk null when they cannot be read.
 */
export async function describeSummary(user, since, until) {
  const day = askedDay(since, until);
  if (day) {
    const [jobs, kept] = await Promise.all([
      Job.summary(user, day.from, day.to),
      part("the oldest job", keptSince(user)),
    ]);
    return { since: day.from.toISOString(), kept, ...jobs, failures: null, runners: null, repositories: null, disk: null };
  }
  const start = dayStart(since);
  const [jobs, kept, failures, topology, repositories, disk] = await Promise.all([
    Job.summary(user, start),
    part("the oldest job", keptSince(user)),
    part("the latest failures", describeLatestFailures(user)),
    part("the runners", describeTopology()),
    part("the repositories", Repository.findFailed()),
    part("the disk", readDisk()),
  ]);
  const all = topology && [...topology.runners, ...topology.builders];
  const inState = (state) => all.filter((r) => r.state === state).map(({ id, name, kind }) => ({ id, name, kind }));
  return {
    since: start.toISOString(),
    kept,
    ...jobs,
    failures,
    runners: all && { checking: all.some((r) => r.connection === "checking"), down: inState("down"), pending: inState("pending") },
    repositories,
    disk: disk && { usedPercent: disk.usedPercent, high: disk.usedPercent >= DISK_HIGH },
  };
}

export default { describeSummary };
