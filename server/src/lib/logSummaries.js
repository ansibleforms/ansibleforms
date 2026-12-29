'use strict';
/******************************************************************/
/*                                                                */
/*  Observability > Logs : what the last days of the audit log    */
/*  and of the server log come to, by the hour, for their figures */
/*  and their charts.                                             */
/*                                                                */
/*  The server log's are counted from its files (one a day). What */
/*  a file came to is kept in memory : a day past is read once,   */
/*  and of today's only what was written since the last time.     */
/*                                                                */
/******************************************************************/
import fs from 'fs';
import zlib from 'zlib';
import { StringDecoder } from 'string_decoder';
import mysql from '../models/db.model.js';
import Log from '../models/log.model.js';
import appConfig from '../../config/app.config.js';
import { entryStart } from './logLines.js';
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
// a file's path and what it came to : { stamp, read (its bytes counted), hours }
const counted = new Map();

/**
 * What a day's file came to, by the hour of its clock.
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
  const zipped = file.endsWith('.gz');
  const { ino, size, mtimeMs } = await fs.promises.stat(file);
  // step 1 : what is known of it : all of a zipped one while it is the same, the start of a plain one,
  // which only grows
  const stamp = zipped ? `${ino}/${size}/${mtimeMs}` : String(ino);
  const before = counted.get(file);
  const known = before?.stamp === stamp && before.read <= size ? before : null;
  if (known && (zipped || known.read === size)) return known.hours;
  const hours =
    known?.hours.map((hour) => ({ ...hour })) ||
    Array.from({ length: 24 }, () => ({ errors: 0, warnings: 0, deprecated: 0, others: 0 }));
  let read = known?.read || 0;

  // step 2 : the lines not counted yet. The last one waits for its end : read again the next time
  const input = fs.createReadStream(file, { start: zipped ? 0 : read });
  let lines = input;
  if (zipped) {
    lines = zlib.createGunzip();
    // a file that cannot be read ends the unzipping with its error, not a wait for ever
    input.on('error', (err) => lines.destroy(err));
    input.pipe(lines);
  }
  const decoder = new StringDecoder('utf8');
  let rest = '';
  let bytes = 0;
  let whole = 0;
  for await (const chunk of lines) {
    const end = chunk.lastIndexOf(10);
    if (end >= 0) whole = bytes + end + 1;
    bytes += chunk.length;
    const parts = (rest + decoder.write(chunk)).split('\n');
    rest = parts.pop();
    for (const part of parts) {
      const entry = entryStart(part);
      if (entry && hours[entry.hour]) hours[entry.hour][COUNTED[entry.level] || 'others'] += 1;
    }
  }
  read = zipped ? size : read + whole;
  counted.set(file, { stamp, read, hours });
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
  // the files gone are forgotten
  for (const file of counted.keys()) if (!fs.existsSync(file)) counted.delete(file);
  return { from, since: all.length ? `${all[0]}T00:00` : null, hours };
}
