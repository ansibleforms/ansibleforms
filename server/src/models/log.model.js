'use strict';
import fs from "fs";
import config from "../../config/log.config.js";
import path from "path";
import zlib from "zlib";
import { StringDecoder } from "string_decoder";
import readLastLines from "read-last-lines";
import moment from "moment";
import momentTz from "moment-timezone";

// ─── the server's log files ───────────────────────────────────────────────────
// winston-daily-rotate-file writes one file a day in LOG_PATH : ansibleforms.YYYY-MM-DD.log,
// named after the server's LOCAL date (moment()), and zips the days past as
// ansibleforms.YYYY-MM-DD.log.gz (zippedArchive). The errors go to their own files
// (ansibleforms.errors.YYYY-MM-DD.log), which the Logs page does not show.

const Log = {

}

// a day as the files name it : four digits, two, two (a real calendar day is checked apart)
const DATE_FORMAT = /^(\d{4})-(\d{2})-(\d{2})$/;
// a main log file of a day, plain or zipped ; the errors files do not match (their middle part)
const LOG_FILE = /^ansibleforms\.(\d{4}-\d{2}-\d{2})\.log(\.gz)?$/;

/**
 * Whether a value is a real calendar day written as YYYY-MM-DD : 2026-02-29 is not (2026 is no
 * leap year), nor 2026-13-01, nor anything with more around it. The only form a path is ever
 * built from.
 *
 * Args:
 *   value (any): the value, a query parameter for example (an array when repeated).
 *
 * Returns:
 *   boolean: true when it is one.
 */
Log.isDate = function (value) {
  if (typeof value !== 'string') return false;
  const m = DATE_FORMAT.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // a Date made from the parts gives the same parts back only for a day that exists
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
};

/**
 * Today, as the log files name it : the server's local date (moment()), the rule the logger's
 * rotation follows.
 *
 * Returns:
 *   string: YYYY-MM-DD.
 */
Log.today = function () {
  return moment().format("YYYY-MM-DD");
};

/**
 * The file of a day : its plain log, else its zipped one, else none.
 *
 * Args:
 *   date (string): the day, YYYY-MM-DD (checked : anything else has no file).
 *
 * Returns:
 *   string|null: the file's path, null when the day has none.
 */
Log.fileFor = function (date) {
  // never a path from a value that is not a day : no '..', no separator can reach it
  if (!Log.isDate(date)) return null;
  // and the path resolved and kept inside LOG_PATH all the same : a second guard, the one code
  // scanning recognises, so no value can ever name a file outside the log folder
  const root = path.resolve(config.path);
  const plain = path.resolve(root, `ansibleforms.${date}.log`);
  if (!plain.startsWith(root + path.sep)) return null;
  if (fs.existsSync(plain)) return plain;
  const zipped = plain + '.gz';
  if (fs.existsSync(zipped)) return zipped;
  return null;
};

/**
 * The days that have a log file, plain or zipped, the newest first. The errors files are not
 * counted : a day with only errors has no log to show.
 *
 * Returns:
 *   Promise<string[]>: the days, YYYY-MM-DD.
 *
 * Raises:
 *   Error: LOG_PATH could not be read.
 */
Log.dates = async function () {
  const names = await fs.promises.readdir(config.path);
  const days = new Set();
  for (const name of names) {
    const m = LOG_FILE.exec(name);
    // a name that looks like a day but is none (2026-02-30) is not offered
    if (m && Log.isDate(m[1])) days.add(m[1]);
  }
  // YYYY-MM-DD sorts as text in the order of the days
  return [...days].sort().reverse();
};

/**
 * The last lines of a zipped log, unzipped as they stream : only the last lines are kept in
 * memory, never the whole day.
 *
 * Args:
 *   file (string): the .gz file.
 *   lines (number): how many of its last lines.
 *
 * Returns:
 *   Promise<string>: the lines, each ended by a newline ; '' for an empty file.
 *
 * Raises:
 *   Error: the file could not be read, or is no gzip.
 */
Log.readZippedTail = function (file, lines) {
  return new Promise((resolve, reject) => {
    const tail = [];
    let rest = '';
    // a character cut in two between chunks is put back together
    const decoder = new StringDecoder('utf8');
    const keep = (line) => {
      tail.push(line);
      // trimmed now and then rather than per line : a shift per line is slow on a long day
      if (tail.length > lines * 2) tail.splice(0, tail.length - lines);
    };
    const input = fs.createReadStream(file);
    const gunzip = zlib.createGunzip();
    input.on('error', reject);
    gunzip.on('error', reject);
    gunzip.on('data', (chunk) => {
      // step 1 : the whole lines of what came, the last part waits for its end
      const parts = (rest + decoder.write(chunk)).split('\n');
      rest = parts.pop();
      for (const part of parts) keep(part);
    });
    gunzip.on('end', () => {
      // step 2 : a last line without its newline counts too
      rest += decoder.end();
      if (rest) keep(rest);
      const last = tail.slice(-lines);
      resolve(last.length ? last.join('\n') + '\n' : '');
    });
    input.pipe(gunzip);
  });
};

/**
 * The last lines of a day's log, its plain file or its zipped one.
 *
 * Args:
 *   lines (number): how many of its last lines.
 *   date (string): the day, YYYY-MM-DD ; today by default.
 *
 * Returns:
 *   Promise<string|null>: the lines, null when the day has no log file.
 *
 * Raises:
 *   Error: the file could not be read.
 */
Log.find = async function (lines, date = Log.today()) {
  const fileName = Log.fileFor(date);
  if (!fileName) return null;
  if (fileName.endsWith('.gz')) return Log.readZippedTail(fileName, lines);
  return readLastLines.read(fileName, lines);
};

/**
 * The days of a range that have a log file, the oldest first.
 *
 * Args:
 *   from (string): the first day, YYYY-MM-DD ; '' for no first one.
 *   to (string): the last day ; '' for no last one.
 *
 * Returns:
 *   Promise<string[]>: the days.
 *
 * Raises:
 *   Error: LOG_PATH could not be read.
 */
Log.datesIn = async function (from, to) {
  return (await Log.dates()).filter((day) => (!from || day >= from) && (!to || day <= to)).reverse();
};

// the days a file covers, kept : asked for every file every 2 seconds. By file day and LOG_TZ
const covers = new Map();
const MAX_COVERS = 5000;

/**
 * The days of the log's clock (LOG_TZ) a file holds. A file turns at the server's local midnight
 * while its lines say the time in LOG_TZ : when the two zones differ it holds the end or the start
 * of the day beside its own too.
 *
 * Args:
 *   date (string): the file's day, YYYY-MM-DD (Log.dates).
 *
 * Returns:
 *   object: { first, last }, YYYY-MM-DD ; both the file's day when the zones agree.
 */
Log.daysOf = function (date) {
  const zone = momentTz.tz.zone(config.tz || '') ? config.tz : 'UTC';
  const key = `${date} ${zone}`;
  if (!covers.has(key)) {
    if (covers.size >= MAX_COVERS) covers.clear();
    const start = moment(date, 'YYYY-MM-DD').startOf('day');
    const end = start.clone().add(1, 'day').startOf('day');
    const dayAt = (ms) => momentTz.tz(ms, zone).format('YYYY-MM-DD');
    covers.set(key, { first: dayAt(start.valueOf()), last: dayAt(end.valueOf() - 1) });
  }
  return covers.get(key);
};

/**
 * The files that hold the entries of a range of days of the log's clock, the oldest first : those
 * days' own, and the ones beside them when LOG_TZ is not the server's zone (Log.daysOf).
 *
 * Args:
 *   from (string): the first day, YYYY-MM-DD ; '' for no first one.
 *   to (string): the last day ; '' for no last one.
 *
 * Returns:
 *   Promise<string[]>: the files' days.
 *
 * Raises:
 *   Error: LOG_PATH could not be read.
 */
Log.filesOf = async function (from, to) {
  return (await Log.dates())
    .filter((day) => (!from || Log.daysOf(day).last >= from) && (!to || Log.daysOf(day).first <= to))
    .reverse();
};

// the last lines of the days past, kept : the page following today over several days reads them
// again every 2 seconds, and they do not change. By file : { stamp, lines (asked), text }
const tails = new Map();
const MAX_TAILS = 100;

/**
 * The last lines of a day's log ; a day past's, read once while its file is the same.
 *
 * Args:
 *   lines (number): how many.
 *   day (string): the day, YYYY-MM-DD.
 *
 * Returns:
 *   Promise<string>: the lines, each ended by a newline ; '' for none, or a day without a file.
 *
 * Raises:
 *   Error: the file could not be read.
 */
async function tailOf(lines, day) {
  const file = Log.fileFor(day);
  if (!file) return '';
  const { size, mtimeMs } = await fs.promises.stat(file);
  const stamp = `${size}/${mtimeMs}`;
  const kept = tails.get(file);
  if (kept?.stamp === stamp && kept.lines >= lines) {
    return kept.text.split('\n').slice(-lines - 1).join('\n');
  }
  const read = (await Log.find(lines, day)) || '';
  const text = read && !read.endsWith('\n') ? read + '\n' : read;
  if (day < Log.today()) {
    // the oldest one kept makes room
    tails.delete(file);
    if (tails.size >= MAX_TAILS) tails.delete(tails.keys().next().value);
    tails.set(file, { stamp, lines, text });
  }
  return text;
}

/**
 * The last lines of the logs of several days, as one : read from the newest day back, only as far
 * as it takes to have them.
 *
 * Args:
 *   lines (number): how many of their last lines.
 *   days (string[]): the days, the oldest first (Log.datesIn).
 *
 * Returns:
 *   Promise<string>: the lines, the oldest first.
 *
 * Raises:
 *   Error: a file could not be read.
 */
Log.findAcross = async function (lines, days) {
  const parts = [];
  let left = lines;
  for (const day of [...days].reverse()) {
    if (left <= 0) break;
    const text = await tailOf(left, day);
    if (!text) continue;
    parts.unshift(text);
    left -= text.split('\n').length - 1;
  }
  return parts.join('');
};

/**
 * The file of a day to download : its plain log, else its zipped one (sent as it is).
 *
 * Args:
 *   date (string): the day, YYYY-MM-DD ; today by default.
 *
 * Returns:
 *   string: the file's path.
 *
 * Raises:
 *   Error: the day has no log file.
 */
Log.getFileName = function (date = Log.today()) {
  const fileName = Log.fileFor(date);
  if (fileName) return fileName;
  throw new Error(`No logfile ansibleforms.${Log.isDate(date) ? date : '(invalid date)'}.log found`);
};

export default Log;
