'use strict';
/******************************************************************/
/*                                                                */
/*  Observability > Logs : what the last days of the audit log    */
/*  and of the server log come to, by the hour, for their figures */
/*  and their charts.                                             */
/*                                                                */
/*  The server log's are counted from its files (one a day), as   */
/*  the Server log page's entries (lib/logEntries.js) : a day     */
/*  past is read once, and of today's only what is new.           */
/*                                                                */
/******************************************************************/
import mysql from '../models/db.model.js';
import Log from '../models/log.model.js';
import appConfig from '../../config/app.config.js';
import { forgetGone, hoursIn } from './logEntries.js';
import { oldestKept, periodStart } from './insights.js';

const HOUR_MS = 60 * 60 * 1000;

// ─── the audit log ───────────────────────────────────────────────────────────

/**
 * What the audit log of a period comes to.
 *
 * Args:
 *   user (object): the caller (the log is whole for whoever may read it).
 *   from (string|undefined): the period's start, ISO ; 30 days ago without one.
 *   to (string|undefined): the moment it ends, ISO ; now without one.
 *
 * Returns:
 *   Promise<object>: { from, hours ({ at, success, failure, denied }, those with an entry), users (how
 *     many different ones) }.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeAudit(user, from, to) {
  const start = periodStart(from);
  const where = `FROM AnsibleForms.\`audit\` WHERE created_at >= ?${to ? ' AND created_at < ?' : ''}`;
  const params = [start, ...(to ? [new Date(to)] : [])];
  const [rows, users] = await Promise.all([
    mysql.do(
      `SELECT TIMESTAMPDIFF(HOUR, CAST(? AS DATETIME), created_at) AS hour, outcome, COUNT(*) AS entries ${where} GROUP BY hour, outcome ORDER BY hour`,
      [start, ...params],
      true,
    ),
    mysql.do(`SELECT COUNT(DISTINCT actor) AS users ${where}`, params, true),
  ]);
  const hours = new Map();
  for (const row of rows || []) {
    const at = new Date(start.getTime() + Number(row.hour) * HOUR_MS).toISOString();
    if (!hours.has(at)) hours.set(at, { at, success: 0, failure: 0, denied: 0 });
    // an outcome nobody knows is not told as a success
    const key = ['success', 'denied'].includes(row.outcome) ? row.outcome : 'failure';
    hours.get(at)[key] += Number(row.entries);
  }
  return { from: start.toISOString(), hours: [...hours.values()], users: Number(users?.[0]?.users || 0) };
}

/**
 * Since when every entry of the audit log is kept.
 *
 * Returns:
 *   Promise<string|null>: the moment, ISO ; null when there is none yet.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function auditKeptSince() {
  const at = await oldestKept('SELECT MIN(created_at) AS at FROM AnsibleForms.`audit`', appConfig.auditRetentionDays);
  return at ? new Date(at).toISOString() : null;
}

// ─── the server log ──────────────────────────────────────────────────────────

// what each level counts as (lib/logger.js LEVELS) ; any other : others
const COUNTED = {
  emerg: 'errors',
  alert: 'errors',
  crit: 'errors',
  error: 'errors',
  warning: 'warnings',
  deprecated: 'deprecated',
};
/**
 * What a file came to, by the day and the hour of the log's clock (lib/logEntries.js counts it).
 *
 * Args:
 *   file (string): its path, plain or zipped.
 *
 * Returns:
 *   Promise<Map>: by hour, YYYY-MM-DDTHH:00, { errors, warnings, deprecated, others } ; those with
 *     an entry.
 *
 * Raises:
 *   Error: the file could not be read.
 */
export async function hoursOf(file) {
  const hours = new Map();
  for (const { at, level, count } of await hoursIn(file)) {
    if (!hours.has(at)) hours.set(at, { errors: 0, warnings: 0, deprecated: 0, others: 0 });
    hours.get(at)[COUNTED[level] || 'others'] += count;
  }
  return hours;
}

/**
 * What the server log of some days comes to, by the hour. The days are those of the log's
 * clock (LOG_TZ) : the times are told without a zone, so a day is the same one on the page.
 *
 * Args:
 *   from (string): the first day, YYYY-MM-DD.
 *   to (string|undefined): the moment it ends, YYYY-MM-DDTHH:mm ; none : now.
 *
 * Returns:
 *   Promise<object>: { from, since (the oldest day kept, null for none), hours ({ at
 *     (YYYY-MM-DDTHH:00), errors, warnings, deprecated, others }, those with an entry) }.
 *
 * Raises:
 *   Error: a file could not be read.
 */
export async function describeLog(from, to) {
  const all = await Log.filesOf('', '');
  const lastDay = to ? to.slice(0, 10) : '';
  // the hours before it, the one it is in too once it has begun
  const lastHour = to ? Number(to.slice(11, 13)) + (to.slice(14, 16) === '00' ? 0 : 1) : 24;
  const asked = (at) =>
    at.slice(0, 10) >= from &&
    (!lastDay || at.slice(0, 10) < lastDay || (at.slice(0, 10) === lastDay && Number(at.slice(11, 13)) < lastHour));
  // an hour may be in two files, when the server's midnight falls in it
  const hours = new Map();
  for (const day of await Log.filesOf(from, lastDay)) {
    const file = Log.fileFor(day);
    // swept since the days were listed
    if (!file) continue;
    for (const [at, counts] of await hoursOf(file)) {
      if (!asked(at)) continue;
      const sum = hours.get(at);
      if (sum) for (const key of Object.keys(counts)) sum[key] += counts[key];
      else hours.set(at, { at, ...counts });
    }
  }
  forgetGone();
  const inOrder = [...hours.values()].sort((a, b) => (a.at < b.at ? -1 : 1));
  return { from, since: all.length ? `${all[0]}T00:00` : null, hours: inOrder };
}
