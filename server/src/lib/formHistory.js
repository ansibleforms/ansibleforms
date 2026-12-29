'use strict';
/******************************************************************/
/*                                                                */
/*  A form's history, for the History button of its page : how    */
/*  long it usually takes, how often it succeeds, and its last    */
/*  runs. The two figures count every user's runs and name no one ; */
/*  the runs listed are the ones the caller may see (visibleJobs), */
/*  and none for a role without the jobs (showJobs).              */
/*                                                                */
/*  Only the main jobs count, not a multistep job's steps, and    */
/*  never a dry run (check mode), which takes another time.       */
/*                                                                */
/******************************************************************/
import appConfig from '../../config/app.config.js';
import mysql from '../models/db.model.js';
import { visibleJobs } from '../models/job.model.js';

// ─── what is read ────────────────────────────────────────────────────────────

// the runs the usual time is worked out from : the last ones
const USUAL_RUNS = 50;
// the runs listed
const LAST_RUNS = 5;

const REAL_RUNS = 'j.form = ? AND j.parent_id IS NULL AND COALESCE(j.check_mode, 0) = 0';

// ─── the usual time ──────────────────────────────────────────────────────────

/**
 * The middle one of some numbers : one job that got stuck does not move it, as it would an average.
 *
 * Args:
 *   numbers (number[]): the numbers, in any order.
 *
 * Returns:
 *   number|null: the middle one, the mean of the middle two for an even count ; null for none.
 */
export function median(numbers) {
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half] : Math.round((sorted[half - 1] + sorted[half]) / 2);
}

/**
 * How long a form usually works : the middle one of its last successful runs. The time a run was
 * paused, waited for a runner or for an approval is not counted. A run whose approval cannot be told
 * apart from its work (one that timed out, a workflow's own approvals) is left out.
 *
 * Args:
 *   form (string): the form's name.
 *
 * Returns:
 *   Promise<number|null>: the seconds ; null while no run can tell.
 *
 * Raises:
 *   Error: the database could not be read.
 */
async function usualSeconds(form) {
  // step 1 : the runs, each from its start, or from the vote that let it go on
  const runs = await mysql.do(
    'SELECT j.id, j.job_type, COALESCE(j.paused_seconds, 0) AS paused, j.approval IS NOT NULL AS approved, ' +
      'TIMESTAMPDIFF(SECOND, j.start, j.end) AS whole, TIMESTAMPDIFF(SECOND, v.at, j.end) AS since_vote ' +
      'FROM AnsibleForms.`jobs` j ' +
      "LEFT JOIN (SELECT job_id, MAX(created_at) AS at FROM AnsibleForms.`approval_votes` WHERE vote = 'approve' GROUP BY job_id) v ON v.job_id = j.id " +
      `WHERE ${REAL_RUNS} AND j.status IN ('success','warning') AND j.end IS NOT NULL ` +
      'ORDER BY j.id DESC LIMIT ?',
    [form, USUAL_RUNS],
    true,
  );
  if (!runs?.length) return null;

  // step 2 : what each waited for a runner, its steps' waits with it
  const ids = runs.map((r) => r.id);
  const waits = await mysql.do(
    'SELECT COALESCE(w.parent_id, w.id) AS id, SUM(w.waited_seconds) AS waited FROM AnsibleForms.`jobs` w ' +
      'WHERE w.waited_seconds IS NOT NULL AND (w.id IN (?) OR w.parent_id IN (?)) GROUP BY COALESCE(w.parent_id, w.id)',
    [ids, ids],
    true,
  );
  const waited = new Map((waits || []).map((w) => [w.id, Number(w.waited) || 0]));

  // step 3 : the work alone
  const seconds = [];
  for (const run of runs) {
    const workflow = run.job_type === 'workflow';
    const asked = Number(run.approved) === 1 || run.since_vote !== null;
    if (asked && (workflow || run.since_vote === null)) continue;
    const worked = Number(asked ? run.since_vote : run.whole) - Number(run.paused);
    // a workflow's nodes may wait side by side : their waits together say nothing of its own
    seconds.push(Math.max(0, worked - (workflow ? 0 : waited.get(run.id) || 0)));
  }
  return median(seconds);
}

// ─── the history ─────────────────────────────────────────────────────────────

/**
 * A form's history.
 *
 * Args:
 *   user (object): the caller, who may open the form (checked by the controller).
 *   form (string): the form's name.
 *
 * Returns:
 *   Promise<object>: { usual (seconds, null while unknown), days (the job retention, 0 : kept for
 *     ever), runs, succeeded (of the runs that ended well or failed in those days), last : [{ id, status, start, end, user, user_type,
 *     paused_seconds, ran_before_pause }], the newest first ; [] without the jobs }.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeFormHistory(user, form) {
  const visible = await visibleJobs(user, 'j.');
  // as far back as jobs are kept (Settings > System > General > Retention)
  const days = Math.max(0, Number(appConfig.jobRetentionDays) || 0);
  const [usual, counts, last] = await Promise.all([
    usualSeconds(form),
    mysql.do(
      `SELECT COUNT(*) AS runs, SUM(j.status IN ('success','warning')) AS succeeded FROM AnsibleForms.\`jobs\` j WHERE ${REAL_RUNS} AND j.status IN ('success','warning','failed')${days ? ' AND COALESCE(j.end, j.start) >= (NOW() - INTERVAL ? DAY)' : ''}`,
      days ? [form, days] : [form],
      true,
    ),
    user?.options?.showJobs === false
      ? []
      : mysql.do(
          `SELECT j.id, j.status, j.start, j.end, j.user, j.user_type, j.paused_seconds, TIMESTAMPDIFF(SECOND, j.start, j.paused_at) - COALESCE(j.paused_seconds, 0) AS ran_before_pause FROM AnsibleForms.\`jobs\` j WHERE j.form = ? AND j.parent_id IS NULL AND ${visible.sql} ORDER BY j.id DESC LIMIT ?`,
          [form, ...visible.params, LAST_RUNS],
          true,
        ),
  ]);
  return {
    usual,
    days,
    runs: Number(counts?.[0]?.runs) || 0,
    succeeded: Number(counts?.[0]?.succeeded) || 0,
    last: last || [],
  };
}
