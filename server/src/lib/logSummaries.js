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
import { LEVELS, forgetGone, readFile } from './logEntries.js';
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
 * What a day's file came to, by the hour of its clock (lib/logEntries.js counts it).
 *
 * Args:
 *   file (string): its path, plain or zipped.
 *
 * Returns:
 *   Promise<object[]>: 24 hours, { errors, warnings, deprecated, others }.
 *
 * Raises:
 *   Error: the file could not be read.
 */
export async function hoursOf(file) {
  const { counts } = await readFile(file);
  const hours = Array.from({ length: 24 }, () => ({ errors: 0, warnings: 0, deprecated: 0, others: 0 }));
  counts.forEach((count, i) => (hours[i % 24][COUNTED[LEVELS[Math.floor(i / 24)]] || 'others'] += count));
  return hours;
}

/**
 * What the server log of some days comes to, by the hour. The days are the files', on the server's
 * clock : the times are told without a zone, so a day is the same one on the page.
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
  const all = await Log.datesIn('', '');
  const lastDay = to ? to.slice(0, 10) : '';
  // the hours before it, the one it is in too once it has begun
  const lastHour = to ? Number(to.slice(11, 13)) + (to.slice(14, 16) === '00' ? 0 : 1) : 24;
  const hours = [];
  for (const day of all) {
    if (day < from || (lastDay && day > lastDay)) continue;
    const file = Log.fileFor(day);
    // swept since the days were listed
    if (!file) continue;
    (await hoursOf(file)).forEach((hour, i) => {
      if (day === lastDay && i >= lastHour) return;
      if (Object.values(hour).some(Boolean)) hours.push({ at: `${day}T${String(i).padStart(2, '0')}:00`, ...hour });
    });
  }
  forgetGone();
  return { from, since: all.length ? `${all[0]}T00:00` : null, hours };
}
