'use strict';
// Every run a schedule has ahead up to a moment (the Summary page's "Scheduled for today") : an
// hourly one has a run per hour. The first is the schedules list's own next_run ; the others come
// from its cron, in the scheduler's timezone, or its rrule, in the rrule's own, up to its end
// (lib/scheduleEnd.js).
import { Cron } from 'croner';
import { nextRunsAsync } from './scheduleRrule.js';
import { runsBeforeEnd } from './scheduleEnd.js';

// the runs of one schedule at most : a day of one that runs every minute
export const RUNS_MAX = 1500;
// a rrule's runs are asked so many at a time : few run more often than hourly
const RRULE_STEPS = [24, 240, RUNS_MAX];

/**
 * The runs of a cron after a moment, up to another.
 *
 * Args:
 *   expression (string): the cron.
 *   timezone (string): the scheduler's timezone.
 *   after (Date): the moment they come after.
 *   until (Date): the moment they come before.
 *
 * Returns:
 *   Date[]: the runs, RUNS_MAX at most.
 */
function cronRuns(expression, timezone, after, until) {
  const cron = new Cron(expression, { paused: true, timezone });
  const runs = [];
  for (let at = cron.nextRun(after); at && at < until && runs.length < RUNS_MAX; at = cron.nextRun(at)) runs.push(at);
  cron.stop();
  return runs;
}

/**
 * The runs of a rrule after a moment, up to another.
 *
 * Args:
 *   rrule (string): the rrule.
 *   after (Date): the moment they come after.
 *   until (Date): the moment they come before.
 *
 * Returns:
 *   Promise<Date[]>: the runs, RUNS_MAX at most.
 */
async function rruleRuns(rrule, after, until) {
  let runs = [];
  for (const count of RRULE_STEPS) {
    runs = await nextRunsAsync(rrule, { after, count });
    // the rule ended, or went past the moment
    if (runs.length < count || runs[runs.length - 1] >= until) break;
  }
  return runs.filter((at) => at < until);
}

/**
 * The runs a schedule has ahead, up to a moment.
 *
 * Args:
 *   row (object): the schedule, with its next_run (models/schedule.model.js : null when it is
 *     turned off, at its end or refused).
 *   until (Date): the moment they come before.
 *   timezone (string): the scheduler's timezone, a cron's.
 *
 * Returns:
 *   Promise<Date[]>: the runs, in order ; its next one alone when the others cannot be worked out.
 */
export async function runsUntil(row, until, timezone) {
  const first = row?.next_run ? new Date(row.next_run) : null;
  if (!first || first >= until) return [];
  if (row.one_time_run) return [first];
  try {
    const more = row.rrule ? await rruleRuns(row.rrule, first, until) : cronRuns(row.cron, timezone, first, until);
    return runsBeforeEnd([first, ...more], row);
  } catch {
    return [first];
  }
}

export default { runsUntil, RUNS_MAX };
