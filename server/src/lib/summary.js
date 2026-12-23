// The instance at a glance (Settings > Overview > Summary, GET /api/v2/system/summary) : its jobs of
// today, the last ones run, the forms run most, and what someone should look at. Each part is read
// where its own page reads it, and one that cannot be read is left out, the others still said.
import Job from "../models/job.model.js";
import Repository from "../models/repository.model.js";
import { describeTopology } from "./topology.js";
import { readDisk } from "./resources.js";
import helpers from "./common.js";
import logger from "./logger.js";

const DAY_MS = 24 * 3600 * 1000;
// a day the clocks change has an hour more
const LONGEST_DAY_MS = 25 * 3600 * 1000;
// from how much used on the disk is said : as the Status page's check and the Resources page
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
 *
 * Returns:
 *   Promise<object>: { since, today, topForms, failingForms, slowForms, topUsers, runners, repositories,
 *     disk } :
 *     the jobs as Job.summary ; runners { checking, down, pending }, down and pending the runners
 *     and builders ({ id, name, kind }) ; repositories { pull, push }, those whose last
 *     pull, and last push, failed ({ id, name }) ; disk { usedPercent, high } ; runners,
 *     repositories and disk null when they cannot be read.
 */
export async function describeSummary(user, since) {
  const start = dayStart(since);
  const [jobs, topology, repositories, disk] = await Promise.all([
    Job.summary(user, start),
    part("the runners", describeTopology()),
    part("the repositories", Repository.findFailed()),
    part("the disk", readDisk()),
  ]);
  const all = topology && [...topology.runners, ...topology.builders];
  const inState = (state) => all.filter((r) => r.state === state).map(({ id, name, kind }) => ({ id, name, kind }));
  return {
    since: start.toISOString(),
    ...jobs,
    runners: all && { checking: all.some((r) => r.connection === "checking"), down: inState("down"), pending: inState("pending") },
    repositories,
    disk: disk && { usedPercent: disk.usedPercent, high: disk.usedPercent >= DISK_HIGH },
  };
}

export default { describeSummary };
