'use strict';
/******************************************************************/
/*                                                                */
/*  The runners and the builders by the hour (runner_hours) : the */
/*  jobs each one ran at once, those that waited and how long it  */
/*  was gone, for the history of Observability > Connections.     */
/*  Added to every minute (lib/capacityHistory.js) ; the jobs     */
/*  that ended are read from the jobs themselves. Those older     */
/*  than KEEP_DAYS go.                                            */
/*                                                                */
/******************************************************************/
import mysql from './db.model.js';
import { KEEP_DAYS } from '../lib/keptDays.js';

const HOURS = 'AnsibleForms.`runner_hours`';

export { KEEP_DAYS };
const HOUR_MS = 60 * 60 * 1000;
export const hourOf = (at) => Math.floor(at / HOUR_MS) * HOUR_MS;
const iso = (at) => new Date(at).toISOString();
// how a job ends, warnings counted as succeeded
const ENDED = "('success','warning','failed','aborted','rejected','abandoned')";
const OUTCOMES = ['succeeded', 'failed', 'aborted', 'rejected', 'abandoned'];

const RunnerHour = {
  /**
   * Adds a minute to its hour, once whichever nodes count it.
   *
   * Args:
   *   at (number): the minute's start, in milliseconds.
   *   rows (object[]): { kind (runners or builders), runner (empty : all of the kind), running (the average
   *     of the minute), highest, highestAt (ms), waiting (the most), down (boolean, null when not known),
   *     maxJobs (null without a limit or not known) }.
   *
   * Returns:
   *   Promise<void>: settles once it is kept.
   *
   * Raises:
   *   Error: the database refused.
   */
  async addMinute(at, rows) {
    if (!rows.length) return;
    // only a minute later than the last one kept (an assignment sees those before it : last_at goes last,
    // and when the highest was before the highest itself)
    const add = (column, value) => `${column} = IF(VALUES(last_at) > last_at, ${value}, ${column})`;
    const updates = [
      add('minutes', 'minutes + 1'),
      add('running_sum', 'running_sum + VALUES(running_sum)'),
      add('running_highest_at', 'IF(VALUES(running_highest) > running_highest, VALUES(running_highest_at), running_highest_at)'),
      add('running_highest', 'GREATEST(running_highest, VALUES(running_highest))'),
      add('waiting_highest', 'GREATEST(waiting_highest, VALUES(waiting_highest))'),
      add('waiting_minutes', 'waiting_minutes + VALUES(waiting_minutes)'),
      add('down_minutes', 'COALESCE(down_minutes + VALUES(down_minutes), VALUES(down_minutes), down_minutes)'),
      add('max_jobs', 'COALESCE(VALUES(max_jobs), max_jobs)'),
      'last_at = GREATEST(last_at, VALUES(last_at))',
    ];
    await mysql.do(
      `INSERT INTO ${HOURS} (hour, kind, runner, minutes, running_sum, running_highest, running_highest_at, waiting_highest, waiting_minutes, down_minutes, max_jobs, last_at) VALUES ${rows.map(() => '(?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')} ON DUPLICATE KEY UPDATE ${updates.join(', ')}`,
      rows.flatMap((r) => [
        ...[new Date(hourOf(at)), r.kind, r.runner, r.running, r.highest, new Date(r.highestAt), r.waiting, r.waiting ? 1 : 0],
        ...[r.down === null ? null : Number(r.down), r.maxJobs, new Date(at)],
      ]),
      true,
    );
  },

  /**
   * The hours since a moment, a row for each runner and builder and one for all of each kind, with the
   * jobs that ended in it.
   *
   * Args:
   *   from (Date): the first one's start.
   *
   * Returns:
   *   Promise<object[]>: { at, kind, runner (empty : all of the kind), minutes (0 for an hour before this was
   *     kept, with jobs only), average, highest, highestAt (null with no minute), waiting, waitingMinutes,
   *     downMinutes and maxJobs (null when not known), succeeded, failed, aborted, rejected, abandoned },
   *     the oldest first.
   *
   * Raises:
   *   Error: the database could not be read.
   */
  async list(from) {
    const start = new Date(hourOf(from.getTime()));
    const [kept, jobs] = await Promise.all([
      mysql.do(`SELECT * FROM ${HOURS} WHERE hour >= ? ORDER BY hour, kind, runner`, [start], true),
      mysql.do(
        `SELECT TIMESTAMPDIFF(HOUR, CAST(? AS DATETIME), j.end) AS hour, j.runner, COALESCE(j.runner_kind, '') = 'builder' AS builder, CASE WHEN j.status IN ('success','warning') THEN 'succeeded' ELSE j.status END AS outcome, COUNT(*) AS jobs FROM AnsibleForms.\`jobs\` j WHERE j.runner IS NOT NULL AND j.end >= ? AND j.status IN ${ENDED} GROUP BY hour, j.runner, builder, outcome`,
        [start, start],
        true,
      ),
    ]);
    const rows = new Map();
    // an hour's row, made when it is not there
    const rowOf = (at, kind, runner) => {
      const key = JSON.stringify([at, kind, runner]);
      if (!rows.has(key)) {
        rows.set(key, {
          ...{ at, kind, runner, minutes: 0, average: 0, highest: 0, highestAt: null, waiting: 0, waitingMinutes: 0 },
          ...{ downMinutes: null, maxJobs: null },
          ...Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0])),
        });
      }
      return rows.get(key);
    };
    for (const r of kept || []) {
      Object.assign(rowOf(iso(r.hour), r.kind, r.runner), {
        minutes: r.minutes,
        average: Math.round((r.running_sum / r.minutes) * 10) / 10,
        highest: r.running_highest,
        highestAt: iso(r.running_highest_at),
        waiting: r.waiting_highest,
        waitingMinutes: r.waiting_minutes,
        downMinutes: r.down_minutes,
        maxJobs: r.max_jobs,
      });
    }
    for (const j of jobs || []) {
      const at = iso(start.getTime() + Number(j.hour) * HOUR_MS);
      const kind = Number(j.builder) ? 'builders' : 'runners';
      for (const runner of [j.runner, '']) rowOf(at, kind, runner)[j.outcome] += Number(j.jobs);
    }
    return [...rows.values()].sort((a, b) => a.at.localeCompare(b.at) || a.runner.localeCompare(b.runner));
  },

  /**
   * Removes the hours older than KEEP_DAYS.
   *
   * Returns:
   *   Promise<void>: settles once they are removed.
   *
   * Raises:
   *   Error: the database refused.
   */
  async prune() {
    await mysql.do(`DELETE FROM ${HOURS} WHERE hour < ?`, [new Date(Date.now() - KEEP_DAYS * 24 * HOUR_MS)], true);
  },
};

export default RunnerHour;
