'use strict';
/******************************************************************/
/*                                                                */
/*  Observability > Insights, its lists. Host changes (what the   */
/*  jobs changed, on which host, for whom), Host failures (what   */
/*  failed there, and why), Approvals (how each one ended) and    */
/*  Notifications (those sent and those that were not).           */
/*                                                                */
/*  All read the jobs the caller may see only (visibleJobs), as   */
/*  the statistics do (insights.js), and go back as far as they   */
/*  are kept.                                                     */
/*                                                                */
/******************************************************************/
import mysql from '../models/db.model.js';
import { visibleJobs } from '../models/job.model.js';
import ApprovalDecision from '../models/approvalDecision.model.js';
import NotificationDelivery, { KEEP_DAYS } from '../models/notificationDelivery.model.js';
import { marks, moment, oldestJob, oldestKept, periodStart, tasksThatFailed } from './insights.js';

// the most rows a list gives : beyond, the last ones and a word that there are more
export const MAX_ROWS = 1000;

// ─── the jobs and hosts of a list ────────────────────────────────────────────

/**
 * The jobs and hosts with an event of a kind since a moment, the last one first : a row per job and
 * host, with the form and the user of its main job (a step's are for whoever may see that one).
 *
 * Args:
 *   user (object): the caller.
 *   start (Date): the period's start.
 *   to (string|undefined): the moment it ends, ISO ; now without one.
 *   which (string): the events, as a condition on e (job_events) and j (jobs), without a value.
 *
 * Returns:
 *   Promise<object[]>: { job_id, root_id, host, last_event, at, form, user, user_type }, one more than
 *     MAX_ROWS at most : there are more, then.
 *
 * Raises:
 *   Error: the database could not be read.
 */
async function jobsAndHosts(user, start, to, which) {
  const visible = await visibleJobs(user, 'r.');
  return (
    (await mysql.do(
      `SELECT j.id AS job_id, r.id AS root_id, e.host, MAX(e.id) AS last_event, MAX(e.time) AS at, r.form, r.user, r.user_type FROM AnsibleForms.\`jobs\` j JOIN AnsibleForms.\`jobs\` r ON r.id = COALESCE(j.parent_id, j.id) JOIN AnsibleForms.\`job_events\` e ON e.job_id = j.id AND ${which} WHERE j.start >= ? ${to ? 'AND j.start < ? ' : ''}AND e.host IS NOT NULL AND ${visible.sql} GROUP BY j.id, r.id, e.host, r.form, r.user, r.user_type ORDER BY at DESC, last_event DESC LIMIT ?`,
      [start, ...(to ? [new Date(to)] : []), ...visible.params, MAX_ROWS + 1],
      true,
    )) || []
  );
}
// a job and host as one key
const keyOf = (row) => `${row.job_id}/${row.host}`;

// ─── Host changes ────────────────────────────────────────────────────────────

// a task's module, out of its stored result : its first "action" (a quote inside a text is
// escaped, so no message is taken for it), read here so the results themselves are not
const MODULE = `IF(LOCATE('"action":"', e.data) > 0, SUBSTRING_INDEX(SUBSTRING(e.data, LOCATE('"action":"', e.data) + 10), '"', 1), NULL)`;

/**
 * What the jobs since a moment changed : a row per job and host, the last change first. A job in
 * check mode changed nothing, so it is left out.
 *
 * Args:
 *   user (object): the caller.
 *   from (string|undefined): the period's start, ISO.
 *   to (string|undefined): the moment it ends, ISO ; now without one.
 *
 * Returns:
 *   Promise<object>: { from, more, changes } : more, whether there are more than MAX_ROWS ;
 *     changes, { job_id, host, at, form, user, user_type, approvers (string[]), tasks
 *     ({ task, module, at }, in their order) }.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeHostChanges(user, from, to) {
  const start = periodStart(from);
  // step 1 : the jobs and hosts with a change
  const found = await jobsAndHosts(user, start, to, "e.type = 'changed' AND COALESCE(j.check_mode, 0) = 0");
  const rows = found.slice(0, MAX_ROWS);
  if (!rows.length) return { from: start.toISOString(), more: false, changes: [] };

  // step 2 : their tasks, and who approved the jobs
  const jobs = [...new Set(rows.map((r) => r.job_id))];
  const voted = [...new Set(rows.flatMap((r) => [r.job_id, r.root_id]))];
  const [events, votes] = await Promise.all([
    mysql.do(
      `SELECT e.job_id, e.host, e.task, e.time, ${MODULE} AS module FROM AnsibleForms.\`job_events\` e WHERE e.job_id IN (${marks(jobs)}) AND e.type = 'changed' AND e.host IS NOT NULL ORDER BY e.job_id, e.\`order\``,
      jobs,
      true,
    ),
    mysql.do(
      `SELECT job_id, user, user_type FROM AnsibleForms.\`approval_votes\` WHERE vote = 'approve' AND job_id IN (${marks(voted)}) ORDER BY id`,
      voted,
      true,
    ),
  ]);

  // step 3 : put together
  const tasks = new Map();
  for (const event of events || []) {
    if (!tasks.has(keyOf(event))) tasks.set(keyOf(event), []);
    tasks.get(keyOf(event)).push({ task: event.task, module: event.module, at: moment(event.time) });
  }
  const approvers = new Map();
  for (const vote of votes || []) {
    if (!approvers.has(vote.job_id)) approvers.set(vote.job_id, new Set());
    approvers.get(vote.job_id).add(`${vote.user} (${vote.user_type})`);
  }
  return {
    from: start.toISOString(),
    more: found.length > MAX_ROWS,
    changes: rows.map((row) => ({
      job_id: row.job_id,
      host: row.host,
      at: moment(row.at),
      form: row.form,
      user: row.user,
      user_type: row.user_type,
      approvers: [...new Set([...(approvers.get(row.root_id) || []), ...(approvers.get(row.job_id) || [])])],
      tasks: tasks.get(keyOf(row)) || [],
    })),
  };
}

// ─── Host failures ───────────────────────────────────────────────────────────

// a failure its task ignores (ignore_errors) : its ignored event comes right after it
const NOT_IGNORED = "NOT EXISTS (SELECT 1 FROM AnsibleForms.`job_events` i WHERE i.job_id = e.job_id AND i.`order` = e.`order` + 1 AND i.type = 'ignored' AND i.host = e.host)";

/**
 * What failed on the hosts of the jobs since a moment : a row per job and host, the last failure
 * first. A job that failed before it reached a host (its playbook not valid, its runner lost) has none.
 *
 * Args:
 *   user (object): the caller.
 *   from (string|undefined): the period's start, ISO.
 *   to (string|undefined): the moment it ends, ISO ; now without one.
 *
 * Returns:
 *   Promise<object>: { from, more, failures } : more, whether there are more than MAX_ROWS ;
 *     failures, { job_id, host, at, form, user, user_type, tasks ({ task, module, error, unreachable,
 *     at }, in their order) }.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeHostFailures(user, from, to) {
  const start = periodStart(from);
  // step 1 : the jobs and hosts with a failure
  const found = await jobsAndHosts(user, start, to, `e.type IN ('failed','unreachable') AND ${NOT_IGNORED}`);
  const rows = found.slice(0, MAX_ROWS);
  if (!rows.length) return { from: start.toISOString(), more: false, failures: [] };

  // step 2 : their tasks that failed
  const tasks = await tasksThatFailed([...new Set(rows.map((r) => r.job_id))]);

  // step 3 : put together, the hosts whose failures were rescued left out
  const failures = rows
    .map((row) => ({
      job_id: row.job_id,
      host: row.host,
      at: moment(row.at),
      form: row.form,
      user: row.user,
      user_type: row.user_type,
      tasks: tasks.get(row.job_id)?.get(row.host) || [],
    }))
    .filter((row) => row.tasks.length);
  return { from: start.toISOString(), more: found.length > MAX_ROWS, failures };
}

// ─── Notifications ──────────────────────────────────────────────────────────────

/**
 * Since when every row of a list about the jobs is kept ; those of a job that is gone are only for who
 * sees every job, so for the others the jobs' time counts too.
 *
 * Args:
 *   user (object): the caller.
 *   sql (string): what reads the oldest row's time, as at.
 *
 * Returns:
 *   Promise<string|null>: the moment, ISO ; null when there is nothing yet.
 *
 * Raises:
 *   Error: the database could not be read.
 */
async function rowsKeptSince(user, sql) {
  const since = [await oldestKept(sql, KEEP_DAYS)];
  if (!(await visibleJobs(user, 'j.')).all) since.push(await oldestJob());
  return since.includes(null) ? null : new Date(Math.max(...since)).toISOString();
}
export const deliveriesKeptSince = (user) =>
  rowsKeptSince(user, 'SELECT MIN(created_at) AS at FROM AnsibleForms.`notification_deliveries`');
export const decisionsKeptSince = (user) =>
  rowsKeptSince(user, 'SELECT MIN(decided_at) AS at FROM AnsibleForms.`approval_decisions`');

/**
 * The notifications sent since a moment, and those that were not, the last ones first.
 *
 * Args:
 *   user (object): the caller.
 *   from (string|undefined): the period's start, ISO.
 *   to (string|undefined): the moment it ends, ISO ; now without one.
 *
 * Returns:
 *   Promise<object>: { from, more, notifications } : more, whether there are more than MAX_ROWS ;
 *     notifications, { id, created_at, channel, type, event, job_id, form, recipients, outcome,
 *     error, job_exists }.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeDeliveries(user, from, to) {
  const start = periodStart(from);
  const visible = await visibleJobs(user, 'j.');
  const rows = await NotificationDelivery.list(start, MAX_ROWS + 1, visible.all ? null : visible, to ? new Date(to) : null);
  return {
    from: start.toISOString(),
    more: rows.length > MAX_ROWS,
    notifications: rows.slice(0, MAX_ROWS).map((row) => ({ ...row, job_exists: !!row.job_exists })),
  };
}

// ─── Approvals ───────────────────────────────────────────────────────────────

/**
 * The approvals decided since a moment, the last ones first.
 *
 * Args:
 *   user (object): the caller.
 *   from (string|undefined): the period's start, ISO.
 *   to (string|undefined): the moment it ends, ISO ; now without one.
 *
 * Returns:
 *   Promise<object>: { from, more, approvals } : more, whether there are more than MAX_ROWS ;
 *     approvals, { id, decided_at, job_id, form, title, result, timed_out, user, on_behalf_of,
 *     comment, waited_seconds, job_exists }.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeApprovals(user, from, to) {
  const start = periodStart(from);
  const visible = await visibleJobs(user, 'j.');
  const rows = await ApprovalDecision.list(start, MAX_ROWS + 1, visible.all ? null : visible, to ? new Date(to) : null);
  return {
    from: start.toISOString(),
    more: rows.length > MAX_ROWS,
    approvals: rows.slice(0, MAX_ROWS).map((row) => ({ ...row, timed_out: !!row.timed_out, job_exists: !!row.job_exists })),
  };
}
