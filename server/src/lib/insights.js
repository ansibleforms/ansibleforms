'use strict';
/******************************************************************/
/*                                                                */
/*  Observability : what the jobs of the last days come to. The   */
/*  statistics (the runs, how many succeed and how long they take,*/
/*  by form) and the last jobs that failed, and why.              */
/*                                                                */
/*  All read the jobs the caller may see only (visibleJobs), as   */
/*  the Summary does, and go back as far as the jobs are kept.    */
/*                                                                */
/******************************************************************/
import mysql from '../models/db.model.js';
import { visibleJobs } from '../models/job.model.js';
import appConfig from '../../config/app.config.js';
import { ANSI, hostsFromEvents } from './failedHosts.js';

// ─── the period ──────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
// without one asked for, and the longest one read
const DEFAULT_DAYS = 30;
const MAX_DAYS = 366;

/**
 * When a period starts : the moment asked for, a year ago at most.
 *
 * Args:
 *   from (string|undefined): the moment, ISO (checked by the controller).
 *
 * Returns:
 *   Date: the start ; 30 days ago without one.
 */
export function periodStart(from) {
  const now = Date.now();
  const at = from ? Date.parse(from) : now - DEFAULT_DAYS * DAY_MS;
  return new Date(Math.max(at, now - MAX_DAYS * DAY_MS));
}

/**
 * When the oldest thing kept is from : what is older may be gone (the retention's sweep) or never was
 * (the app is newer).
 *
 * Args:
 *   sql (string): what reads the oldest one's time, as at.
 *   days (number): how many days they are kept, 0 for always.
 *
 * Returns:
 *   Promise<number|null>: the moment, in milliseconds ; null when there is nothing yet.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function oldestKept(sql, days) {
  const at = (await mysql.do(sql, [], true))?.[0]?.at;
  return at ? Math.max(new Date(at).getTime(), days > 0 ? Date.now() - days * DAY_MS : 0) : null;
}
export const oldestJob = () => oldestKept('SELECT MIN(start) AS at FROM AnsibleForms.`jobs`', appConfig.jobRetentionDays);

/**
 * Since when every job is kept : a period that starts before it cannot be compared with another.
 *
 * Returns:
 *   Promise<string|null>: the moment, ISO ; null when there is nothing yet.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function keptSince() {
  const at = await oldestJob();
  return at ? new Date(at).toISOString() : null;
}

// ─── Statistics ──────────────────────────────────────────────────────────────

// what a run came to : succeeded, failed, or the status it ended with before a result (aborted by
// somebody, rejected by an approver, abandoned with its runner)
const STOPPED = ['aborted', 'rejected', 'abandoned'];
const ENDED = "('success','warning','failed','aborted','rejected','abandoned')";
const OUTCOME = "CASE WHEN j.status IN ('success','warning') THEN 'succeeded' ELSE j.status END";
// how long it ran, as the jobs list counts it : without the time it was paused
const SECONDS = 'GREATEST(0, TIMESTAMPDIFF(SECOND, j.start, j.end) - COALESCE(j.paused_seconds, 0))';

/**
 * The runs of a period : by the hour and form, for the page to add up in its own days, and by form.
 * The main jobs that ended, not a multistep job's steps.
 *
 * Args:
 *   user (object): the caller.
 *   from (string|undefined): the period's start, ISO.
 *   to (string|undefined): the moment it ends, ISO (a single day of it) ; now without one.
 *
 * Returns:
 *   Promise<object>: { from, hours, forms } :
 *     hours, { at, form, succeeded, failed, aborted, rejected, abandoned } for each hour a form ran in ;
 *     forms, { form, runs, succeeded, failed, aborted, rejected, abandoned, seconds (the succeeded runs' together),
 *     timed (how many those are), longest, waited (the seconds its jobs waited for a runner, together), waits
 *     (how many did, those taken at once too), users, topUser, topUserRuns, last }, the most run first.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeStatistics(user, from, to) {
  const start = periodStart(from);
  const visible = await visibleJobs(user, 'j.');
  const which = `j.parent_id IS NULL AND j.status IN ${ENDED} AND j.start >= ? ${to ? 'AND j.start < ? ' : ''}AND ${visible.sql}`;
  const where = `FROM AnsibleForms.\`jobs\` j WHERE ${which}`;
  const params = [start, ...(to ? [new Date(to)] : []), ...visible.params];
  const [byHour, byForm, byUser, byWait] = await Promise.all([
    mysql.do(
      `SELECT TIMESTAMPDIFF(HOUR, CAST(? AS DATETIME), j.start) AS hour, j.form, ${OUTCOME} AS outcome, COUNT(*) AS runs ${where} GROUP BY hour, j.form, outcome ORDER BY hour, j.form`,
      [start, ...params],
      true,
    ),
    mysql.do(
      `SELECT j.form, COUNT(*) AS runs, SUM(j.status IN ('success','warning')) AS succeeded, SUM(j.status = 'failed') AS failed, ${STOPPED.map((s) => `SUM(j.status = '${s}') AS ${s}`).join(', ')}, SUM(CASE WHEN j.status IN ('success','warning') AND j.end IS NOT NULL THEN ${SECONDS} END) AS seconds, SUM(j.status IN ('success','warning') AND j.end IS NOT NULL) AS timed, MAX(CASE WHEN j.status IN ('success','warning') THEN ${SECONDS} END) AS longest, MAX(j.start) AS last ${where} GROUP BY j.form ORDER BY runs DESC, j.form`,
      params,
      true,
    ),
    mysql.do(
      `SELECT j.form, j.user, j.user_type, COUNT(*) AS runs ${where} GROUP BY j.form, j.user, j.user_type ORDER BY runs DESC, j.user`,
      params,
      true,
    ),
    // the waits for a runner, a multistep's or workflow's steps each its own (runners/common.js)
    mysql.do(
      `SELECT j.form, SUM(w.waited_seconds) AS waited, COUNT(*) AS waits FROM AnsibleForms.\`jobs\` w JOIN AnsibleForms.\`jobs\` j ON j.id = COALESCE(w.parent_id, w.id) WHERE w.waited_seconds IS NOT NULL AND ${which} GROUP BY j.form`,
      params,
      true,
    ),
  ]);

  // step 1 : the hours of each form, their outcomes side by side
  const hours = new Map();
  for (const row of byHour || []) {
    const at = new Date(start.getTime() + Number(row.hour) * 60 * 60 * 1000).toISOString();
    const key = `${row.hour}/${row.form}`;
    if (!hours.has(key)) hours.set(key, { at, form: row.form, succeeded: 0, failed: 0, aborted: 0, rejected: 0, abandoned: 0 });
    hours.get(key)[row.outcome] = Number(row.runs);
  }
  // step 2 : who runs each form, the one who runs it the most first (as read)
  const users = new Map();
  for (const row of byUser || []) {
    const of = users.get(row.form) || { count: 0, user: row.user, user_type: row.user_type, runs: Number(row.runs) };
    of.count += 1;
    users.set(row.form, of);
  }
  const waits = new Map((byWait || []).map((row) => [row.form, row]));
  // step 3 : the forms
  const forms = (byForm || []).map((row) => {
    const top = users.get(row.form);
    return {
      form: row.form,
      runs: Number(row.runs),
      succeeded: Number(row.succeeded),
      failed: Number(row.failed),
      ...Object.fromEntries(STOPPED.map((s) => [s, Number(row[s])])),
      seconds: Number(row.seconds) || 0,
      timed: Number(row.timed) || 0,
      longest: row.longest === null ? null : Number(row.longest),
      waited: Number(waits.get(row.form)?.waited) || 0,
      waits: Number(waits.get(row.form)?.waits) || 0,
      users: top?.count || 0,
      topUser: top ? { user: top.user, user_type: top.user_type, runs: top.runs } : null,
      last: row.last,
    };
  });
  return { from: start.toISOString(), hours: [...hours.values()], forms };
}

// ─── why a task failed ───────────────────────────────────────────────────────

// an event's time (unix seconds) as ISO, a list's marks in a query
export const moment = (seconds) => (seconds === null ? null : new Date(Number(seconds) * 1000).toISOString());
export const marks = (list) => list.map(() => '?').join(',');

// what says that something failed, not what : a command's exit, a loop's items
const COMMAND_FAILED = /non-zero return code/i;
const ITEMS_FAILED = /^(one or more|all) items (failed|skipped)/i;
// the longest reason given : the whole of it is on the job's page
const MAX_REASON = 300;

/**
 * Why a task failed, in a line : its message ; a command's, which only says that it failed, the last
 * line of its error output, else its exit code.
 *
 * Args:
 *   data (object|null): the event's summary ({ msg, stderr, rc }).
 *
 * Returns:
 *   string: the reason, '' when it said none.
 */
export function failureReason(data) {
  const said = data?.msg ?? '';
  let text = typeof said === 'string' ? said : JSON.stringify(said);
  if (COMMAND_FAILED.test(text)) {
    const last = String(data.stderr || '').split('\n').map((line) => line.trim()).filter(Boolean).at(-1);
    text = last || (Number.isFinite(data.rc) ? `${text} (rc=${data.rc})` : text);
  }
  // (Ansible's own words before the reason)
  text = text.replace(/^(?:(?:Task|Action) failed: )+/, '').replace(/\s+/g, ' ').trim();
  return text.length > MAX_REASON ? `${text.slice(0, MAX_REASON)}…` : text;
}

/**
 * The tasks that failed on each host of a job, those that failed the host only : not one its playbook
 * ignored, nor those of a host whose failures were all rescued (hostsFromEvents).
 *
 * Args:
 *   events (object[]): the job's events, in order : its failed, unreachable, ignored and stats ones,
 *     and the failed items of its loops, { type, host, task, time, data (parsed) }.
 *
 * Returns:
 *   Map<string, object[]>: host -> { task, module, error, unreachable, at }.
 */
export function failedTasks(events) {
  const failed = new Set(hostsFromEvents(events.filter((e) => e.type !== 'item')));
  const tasks = new Map();
  // the first failed item of the loop a host is in : its reason is the loop's
  const items = new Map();
  events.forEach((event, i) => {
    const { type, host, data } = event;
    if (type === 'item') {
      if (!items.has(host)) items.set(host, event);
      return;
    }
    if (type !== 'failed' && type !== 'unreachable') return;
    const item = items.get(host);
    items.delete(host);
    const next = events[i + 1];
    if (!failed.has(host) || (next?.type === 'ignored' && next.host === host)) return;
    const reason = failureReason(data);
    const ofItem = item && item.task === event.task && (!reason || ITEMS_FAILED.test(reason)) ? failureReason(item.data) : '';
    if (!tasks.has(host)) tasks.set(host, []);
    tasks.get(host).push({
      task: event.task,
      module: data?.action || null,
      error: ofItem || reason,
      unreachable: type === 'unreachable',
      at: moment(event.time),
    });
  });
  return tasks;
}

/**
 * The tasks that failed in some jobs (failedTasks), read from their events.
 *
 * Args:
 *   jobs (number[]): the jobs, one at least.
 *
 * Returns:
 *   Promise<Map<number, Map>>: job -> host -> its failed tasks ; a job without events is not in it.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function tasksThatFailed(jobs) {
  // step 1 : what tells it : the results, those ignored, the recaps, the loops' items
  const events = await mysql.do(
    `SELECT e.job_id, e.type, e.host, e.task, e.time, e.data FROM AnsibleForms.\`job_events\` e WHERE e.job_id IN (${marks(jobs)}) AND (e.type IN ('failed','unreachable','ignored','stats') OR (e.type = 'item' AND e.data LIKE '%"status":"failed"%')) ORDER BY e.job_id, e.\`order\``,
    jobs,
    true,
  );
  const byJob = new Map();
  for (const event of events || []) {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      data = { msg: event.data };
    }
    if (!byJob.has(event.job_id)) byJob.set(event.job_id, []);
    byJob.get(event.job_id).push({ ...event, data });
  }

  // step 2 : each job's own
  return new Map([...byJob].map(([job, list]) => [job, failedTasks(list)]));
}

// ─── the latest failures ─────────────────────────────────────────────────────

/**
 * Why a job failed when no task says it (its runner disabled, its playbook not valid) : the last line
 * of its error output, without Ansible's "[ERROR]:".
 *
 * Args:
 *   job (number): the job.
 *
 * Returns:
 *   Promise<string>: the reason, '' when it said none.
 *
 * Raises:
 *   Error: the database could not be read.
 */
async function lastError(job) {
  const rows = await mysql.do(
    "SELECT output FROM AnsibleForms.`job_output` WHERE job_id = ? AND output_type = 'stderr' ORDER BY `order` DESC LIMIT 1",
    [job],
    true,
  );
  const line = String(rows?.[0]?.output || '').replace(ANSI, '').split('\n').map((l) => l.trim()).filter(Boolean).at(-1) || '';
  return failureReason({ msg: line.replace(/^\[ERROR\]:\s*/, '') });
}

/**
 * The last jobs that failed, whenever that was or in a period, and why (the Summary's) : the main jobs, one whose
 * step failed with that step's reason.
 *
 * Args:
 *   user (object): the caller ; the jobs are those they may see.
 *   count (number): how many at most.
 *   from (Date|null): those that ended since then only.
 *   to (Date|null): and before then.
 *
 * Returns:
 *   Promise<object[]>: { id, form, end, user, user_type, hosts (string[], those
 *     it failed on ; none when it reached none), error }, the last one first.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeLatestFailures(user, count = 5, from = null, to = null) {
  // step 1 : the jobs, and their steps that failed
  const visible = await visibleJobs(user, 'j.');
  const jobs = (await mysql.do(
    `SELECT j.id, j.form, j.end, j.user, j.user_type FROM AnsibleForms.\`jobs\` j WHERE j.parent_id IS NULL AND j.status = 'failed' AND ${visible.sql}${from ? ' AND j.end >= ?' : ''}${to ? ' AND j.end < ?' : ''} ORDER BY j.end DESC, j.id DESC LIMIT ?`,
    [...visible.params, ...[from, to].filter(Boolean), count],
    true,
  )) || [];
  if (!jobs.length) return [];
  const ids = jobs.map((j) => j.id);
  const steps = (await mysql.do(
    `SELECT id, parent_id FROM AnsibleForms.\`jobs\` WHERE parent_id IN (${marks(ids)}) AND status = 'failed' ORDER BY id`,
    ids,
    true,
  )) || [];

  // step 2 : the first task that failed in each, or in its steps ; else its last error
  const tasks = await tasksThatFailed([...ids, ...steps.map((s) => s.id)]);
  return Promise.all(jobs.map(async (job) => {
    const own = [...steps.filter((s) => s.parent_id === job.id).map((s) => s.id), job.id];
    const failed = own.flatMap((id) => [...(tasks.get(id) || [])]);
    const said = failed.flatMap(([, list]) => list).find((task) => task.error)?.error;
    return { ...job, hosts: [...new Set(failed.map(([host]) => host))], error: said || (await lastError(own[0])) };
  }));
}
