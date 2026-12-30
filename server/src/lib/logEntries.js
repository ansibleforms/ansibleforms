'use strict';
/******************************************************************/
/*                                                                */
/*  The server log's entries, over every day kept, a page at a    */
/*  time : searched, filtered by level and sorted here, so the    */
/*  Server log page holds only the rows it shows.                 */
/*                                                                */
/*  A day's file is read through once for a search, then only     */
/*  what was written to it since : kept of it are how many        */
/*  entries match, by level and hour, and where each starts. A    */
/*  page is then found by counting, and only its own entries are  */
/*  read again.                                                   */
/*                                                                */
/******************************************************************/
import fs from 'fs';
import { pipeline } from 'stream';
import zlib from 'zlib';
import moment from 'moment-timezone';
import Log from '../models/log.model.js';
import logConfig from '../../config/log.config.js';
import { entryStart } from './logLines.js';

// the levels, the most severe first (lib/logger.js LEVELS : deprecated ranks with a warning) ; any
// other word is counted after them
export const LEVELS = ['emerg', 'alert', 'crit', 'error', 'warning', 'deprecated', 'notice', 'info', 'debug'];
const KINDS = LEVELS.length + 1;
// a kind's name : its level, other for those of no known one
const nameOf = (kind) => LEVELS[kind] || 'other';
const kindOf = (level) => (LEVELS.includes(level) ? LEVELS.indexOf(level) : LEVELS.length);

// the most entries a page holds
const MAX_PAGE = 500;
// the entries whose place is kept, over every file and search (8 bytes each), and the files' counts
const MAX_PLACES = 5000000;
const MAX_READ = 3000;
// the entries of a download read at once ; more of a zipped day, unzipped from its start each time
const DOWNLOAD_BATCH = 20000;
const ZIPPED_BATCH = 100000;
// from one entry to the next further on than this, a plain file is opened again there
const JUMP_BYTES = 256 * 1024;

const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD.MM.YYYY'];
// eslint-disable-next-line no-control-regex -- the colour codes are control characters
const COLOURS = /\x1b\[[\d;]*m/g;
const TEXT_START = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?::\d+)? [a-z]+: ?/;
// the request at the end of a text entry
const REQUEST = /\s\[req ([^\]\s]+)\]$/;

// ─── reading a file ──────────────────────────────────────────────────────────

/**
 * Reads the entries of a file, in the order they were written. The lines before the first one
 * belong to none.
 *
 * Args:
 *   file (string): its path, plain or zipped.
 *   from (number): the byte to start at, an entry's start (of the text, for a zipped one).
 *   onEntry (Function): called with each, { at (the byte it starts at), day, hour, level, lines } ; false
 *     returned stops the reading.
 *
 * Returns:
 *   Promise<void>: settles once read.
 *
 * Raises:
 *   Error: the file could not be read.
 */
async function walk(file, from, onEntry) {
  const zipped = file.endsWith('.gz');
  const source = fs.createReadStream(file, { start: zipped ? 0 : from });
  // (a file that cannot be read ends the unzipping with its error ; the reading stopped closes both)
  const input = zipped ? pipeline(source, zlib.createGunzip(), () => {}) : source;
  let entry = null;
  // the start of a line whose end has not come, and the byte it starts at
  let rest = Buffer.alloc(0);
  let at = zipped ? 0 : from;
  const take = (line) => {
    const start = at >= from ? entryStart(line) : null;
    if (!start) {
      entry?.lines.push(line);
      return true;
    }
    const goesOn = !entry || onEntry(entry) !== false;
    entry = goesOn ? { at, ...start, lines: [line] } : null;
    return goesOn;
  };
  for await (const chunk of input) {
    const text = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    let start = 0;
    for (let end = text.indexOf(10); end >= 0; end = text.indexOf(10, start)) {
      const last = end > start && text[end - 1] === 13 ? end - 1 : end;
      if (!take(text.toString('utf8', start, last))) return;
      at += end + 1 - start;
      start = end + 1;
    }
    rest = text.subarray(start);
  }
  // a day past ends where it ends ; a line still being written is read once it is whole
  if (zipped && rest.length && !take(rest.toString('utf8'))) return;
  if (entry) onEntry(entry);
}

/**
 * An entry as the page shows it.
 *
 * Args:
 *   entry (object): the entry (walk).
 *
 * Returns:
 *   object: { time (ISO), level, message (all its lines, without colours), request (its id, '' for
 *     none) }.
 */
export function describeEntry({ level, lines }) {
  if (lines[0].startsWith('{')) {
    const data = JSON.parse(lines[0]);
    const message = typeof data.message === 'string' ? data.message : JSON.stringify(data.message);
    const text = [message, ...lines.slice(1)].join('\n').replace(COLOURS, '').trimEnd();
    return { time: moment(data.time).toISOString(), level, message: text, request: String(data.requestId || '') };
  }
  const text = lines.join('\n').replace(COLOURS, '').trimEnd();
  const [start, wall] = TEXT_START.exec(text);
  const at = moment.tz(wall, 'YYYY-MM-DD HH:mm:ss', logConfig.tz || 'UTC');
  return {
    time: at.isValid() ? at.toISOString() : null,
    level,
    message: text.slice(start.length).replace(REQUEST, ''),
    request: REQUEST.exec(text)?.[1] || '',
  };
}

// ─── the search ──────────────────────────────────────────────────────────────

/**
 * What finds an entry by what the page shows of it : its time on the user's clock, its level in
 * their language, and all of its text.
 *
 * Args:
 *   query (object): search (the text), levels (those whose name holds it, by commas), timezone (the
 *     user's) and dateFormat (theirs).
 *
 * Returns:
 *   object|null: { key (what it looks for, as text), finds ((entry) => boolean) } ; null for none.
 */
export function searchOf(query) {
  const text = String(query.search || '').trim().toLowerCase();
  if (!text) return null;
  const levels = new Set(String(query.levels || '').split(',').filter(Boolean));
  const zone = moment.tz.zone(String(query.timezone || '')) ? query.timezone : 'UTC';
  const format = DATE_FORMATS.includes(query.dateFormat) ? query.dateFormat : DATE_FORMATS[0];
  // a time without a digit is none : its clock is not worked out
  const looksLikeTime = /^[\d:/. -]+$/.test(text) && /\d/.test(text);
  // the entries of a minute come together : their minute is worked out once
  let minute = '';
  let shown = '';
  const shownTime = (line) => {
    const wall = TEXT_START.exec(line.replace(COLOURS, ''))?.[1];
    if (!wall) {
      const { time } = describeEntry({ level: '', lines: [line] });
      return moment(time).tz(zone).format(`${format} HH:mm:ss`);
    }
    if (wall.slice(0, 16) !== minute) {
      minute = wall.slice(0, 16);
      shown = moment.tz(minute, 'YYYY-MM-DD HH:mm', logConfig.tz || 'UTC').tz(zone).format(`${format} HH:mm`);
    }
    return `${shown}:${wall.slice(17)}`;
  };
  const finds = (entry) => {
    if (levels.has(entry.level)) return true;
    const written = entry.lines.join('\n').replace(COLOURS, '');
    if (written.toLowerCase().includes(text)) return true;
    if (looksLikeTime && shownTime(entry.lines[0]).includes(text)) return true;
    // a json line writes a message's quotes and line ends its own way
    return written.startsWith('{') && describeEntry(entry).message.toLowerCase().includes(text);
  };
  return { key: JSON.stringify([text, [...levels].sort(), zone, format, logConfig.tz]), finds };
}

// ─── what is kept of a file ──────────────────────────────────────────────────

// by file and search : { stamp, size, next (where the last entry starts : the next reading goes on
// there), last (that entry's place, null when it does not match), counts (by day, level and hour),
// places }. A place is the byte an entry starts at, its day, its level and its hour in one number. The day
// is the entry's own, told from the file's : a file may hold hours of the days beside it (Log.daysOf)
const kept = new Map();
const DAY_MS = 24 * 60 * 60 * 1000;
// how far from the file's day an entry's may be : no two zones are more than two days apart
const BESIDE = 2;
const DAY = KINDS * 24;
const PLACE = DAY * (2 * BESIDE + 1);
const startOf = (place) => Math.floor(place / PLACE);
const besideAt = (place) => Math.floor((place % PLACE) / DAY) - BESIDE;
const kindAt = (place) => Math.floor((place % DAY) / 24);
const hourAt = (place) => place % 24;
// a day some days after another, YYYY-MM-DD
const dayAfter = (day, n) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/**
 * How the entries of a file are placed. Each is counted on a day the file covers : one stamped
 * outside of them (written as the day turned, or while LOG_TZ was another) on the nearest, so none is
 * ever left out.
 *
 * Args:
 *   file (string): the file's path, named after its day.
 *
 * Returns:
 *   Function: (entry) => its place.
 */
function placerOf(file) {
  const day = /(\d{4}-\d{2}-\d{2})\.log(\.gz)?$/.exec(file)?.[1];
  const covered = day && Log.daysOf(day);
  const first = day ? daysBetween(day, covered.first) : 0;
  const last = day ? daysBetween(day, covered.last) : 0;
  // the entries of a day come together : it is worked out once
  let seen = null;
  let beside = 0;
  return (entry) => {
    if (entry.day !== seen) {
      seen = entry.day;
      beside = Math.min(Math.max(day ? daysBetween(day, seen) || 0 : 0, first), last);
    }
    return entry.at * PLACE + (beside + BESIDE) * DAY + kindOf(entry.level) * 24 + entry.hour;
  };
}

// the readings on their way, by file and search : two pages that ask the same wait for one
const readings = new Map();

/**
 * What a file holds of a search, read as far as it is written.
 *
 * Args:
 *   file (string): its path.
 *   search (object|null): the search (searchOf) ; null for every entry.
 *   placed (boolean): whether its entries' places are needed, not only how many there are.
 *
 * Returns:
 *   Promise<object>: { counts, places }.
 *
 * Raises:
 *   Error: the file could not be read.
 */
export async function readFile(file, search = null, placed = false) {
  // (another LOG_TZ : other days and hours)
  const key = `${file}\n${logConfig.tz}\n${search?.key || ''}`;
  // one on its way may have begun before the last lines, or without the places : asked again after it
  while (readings.has(key)) await readings.get(key).catch(() => {});
  const reading = readOn(key, file, search, placed);
  readings.set(key, reading);
  try {
    return await reading;
  } finally {
    readings.delete(key);
  }
}

/**
 * Reads what was written to a file since the last time (readFile).
 *
 * Args:
 *   key (string): the file and the search, as they are kept.
 *   file (string): its path.
 *   search (object|null): the search.
 *   placed (boolean): whether the places are needed.
 *
 * Returns:
 *   Promise<object>: what is kept of it.
 *
 * Raises:
 *   Error: the file could not be read.
 */
async function readOn(key, file, search, placed) {
  // step 1 : what is known of it : a zipped one while it is the same, a plain one only grows
  const { ino, size, mtimeMs } = await fs.promises.stat(file);
  const stamp = file.endsWith('.gz') ? `${ino}/${size}/${mtimeMs}` : String(ino);
  let known = kept.get(key);
  if (known && (known.stamp !== stamp || known.size > size || (placed && !known.places))) known = null;
  if (known?.size === size) {
    // asked last, forgotten last
    kept.delete(key);
    kept.set(key, known);
    return known;
  }
  // step 2 : the entries from the last one on, which may have got more lines
  const found = [];
  let last = null;
  let next = known?.next || 0;
  const placeOf = placerOf(file);
  await walk(file, next, (entry) => {
    next = entry.at;
    last = !search || search.finds(entry) ? placeOf(entry) : null;
    if (last !== null) found.push(last);
  });
  // step 3 : added to what is kept, at once, so nobody reads it half done
  const now = known || { stamp, last: null, counts: new Uint32Array(PLACE), places: [] };
  if (now.last !== null) {
    now.counts[now.last % PLACE] -= 1;
    now.places?.pop();
  }
  for (const place of found) {
    now.counts[place % PLACE] += 1;
    now.places?.push(place);
  }
  Object.assign(now, { size, next, last });
  kept.delete(key);
  kept.set(key, now);
  forget(now);
  return now;
}

/**
 * Makes room : the places first, those asked longest ago, then the oldest files' counts.
 *
 * Args:
 *   current (object): what was just read, which stays.
 */
function forget(current) {
  let places = 0;
  for (const one of kept.values()) places += one.places?.length || 0;
  for (const [key, one] of kept) {
    if (places <= MAX_PLACES && kept.size <= MAX_READ) return;
    if (one === current) continue;
    places -= one.places?.length || 0;
    one.places = null;
    if (kept.size > MAX_READ) kept.delete(key);
  }
}

/**
 * How many entries a file holds, by level and hour of the log's clock.
 *
 * Args:
 *   file (string): its path, named after its day.
 *
 * Returns:
 *   Promise<object[]>: { at (YYYY-MM-DDTHH:00), level (other for an unknown one), count }, those with
 *     an entry.
 *
 * Raises:
 *   Error: the file could not be read.
 */
export async function hoursIn(file) {
  const { counts } = await readFile(file);
  const day = /(\d{4}-\d{2}-\d{2})\.log(\.gz)?$/.exec(file)[1];
  const found = [];
  counts.forEach((count, place) => {
    if (!count) return;
    const at = `${dayAfter(day, besideAt(place))}T${String(hourAt(place)).padStart(2, '0')}:00`;
    found.push({ at, level: nameOf(kindAt(place)), count });
  });
  return found;
}

/**
 * Forgets the files that are gone (the retention's, a day zipped).
 */
export function forgetGone() {
  for (const key of kept.keys()) if (!fs.existsSync(key.split('\n')[0])) kept.delete(key);
}

// ─── a page ──────────────────────────────────────────────────────────────────

/**
 * What a request asks of the entries.
 *
 * Args:
 *   query (object): the request's query : hidden (the levels left out, by commas), sort (time or
 *     level), dir (asc or desc), until (where the list ends, as an answer gave it), and the search's
 *     (searchOf).
 *
 * Returns:
 *   object|null: { search, hidden (Set), sort, dir (1, -1), until ({ day, at }, null for none) } ;
 *     null when it asks no order there is, or an until that is none.
 */
export function readQuery(query) {
  const { sort = '', dir = 'desc', until = '' } = query;
  if (!['', 'time', 'level'].includes(sort) || !['asc', 'desc'].includes(dir) || typeof until !== 'string') return null;
  const end = untilOf(until);
  if (until && !end) return null;
  return {
    search: searchOf(query),
    hidden: new Set(String(query.hidden || '').split(',').filter(Boolean)),
    sort,
    dir: dir === 'asc' ? 1 : -1,
    until: end,
  };
}

/**
 * Where a list ends, as an answer gave it.
 *
 * Args:
 *   text (string): the file's day and the byte after its last entry's start, 2026-12-29_1234.
 *
 * Returns:
 *   object|null: { day, at } ; null when it is none.
 */
function untilOf(text) {
  const end = /^(\d{4}-\d{2}-\d{2})_(\d{1,15})$/.exec(text);
  return end && { day: end[1], at: Number(end[2]) };
}

/**
 * The entries of some days, as parts in the order asked, each with how many it has : the list, none
 * of it read.
 *
 * Args:
 *   ask (object): the question (readQuery).
 *   days (object): { from, to }, the first and the last day, '' for none.
 *   hour (number|undefined): only this hour of them.
 *
 * Returns:
 *   Promise<object>: { parts ({ day, file, size, takes ((place) => boolean), newest (its last ones
 *     first) }), total, levels (those there are, hidden or not ; other for an unknown one), newer (those after until), end (where
 *     the list ends now, for until) }.
 *
 * Raises:
 *   Error: a file could not be read.
 */
async function listOf(ask, days, hour) {
  const levels = new Set();
  let newer = 0;
  const { from = '', to = '' } = days;
  const names = await Log.filesOf(from, to);
  let end = `${names.at(-1) || Log.today()}_0`;
  // step 1 : each day's file, the newest first, and how many entries of each level it adds
  const files = [];
  for (const day of [...names].reverse()) {
    const file = Log.fileFor(day);
    // swept since the days were listed
    if (!file) continue;
    const cut = ask.until?.day === day;
    const { counts, places, next } = await readFile(file, ask.search, cut);
    if (day === names.at(-1)) end = `${day}_${next + 1}`;
    // those of the days and the hour asked
    const own = Array.from({ length: 2 * BESIDE + 1 }, (_, i) => dayAfter(day, i - BESIDE));
    const inDays = own.map((one) => (!from || one >= from) && (!to || one <= to));
    const isAsked = (place) => inDays[besideAt(place) + BESIDE] && (hour === undefined || hourAt(place) === hour);
    // (the reading may go on while a page is found : the counts are taken now)
    const sizes = new Array(KINDS).fill(0);
    counts.forEach((count, place) => count && isAsked(place) && (sizes[kindAt(place)] += count));
    const shown = (kind) => !ask.hidden.has(nameOf(kind));
    const isAfter = ask.until && (day > ask.until.day || cut);
    if (isAfter && !cut) {
      newer += sizes.reduce((n, size, kind) => (shown(kind) ? n + size : n), 0);
      continue;
    }
    for (let i = places && cut ? places.length - 1 : -1; i >= 0 && startOf(places[i]) >= ask.until.at; i--) {
      if (!isAsked(places[i])) continue;
      sizes[kindAt(places[i])] -= 1;
      if (shown(kindAt(places[i]))) newer += 1;
    }
    sizes.forEach((size, kind) => size && levels.add(nameOf(kind)));
    const before = cut ? ask.until.at : Infinity;
    files.push({ day, file, sizes, shown, takes: (place) => isAsked(place) && startOf(place) < before });
  }
  // step 2 : the parts : the days, or each level's days, its newest entries first
  const part = ({ day, file, sizes, takes }, kinds, newest) => ({
    ...{ day, file, newest },
    size: kinds.reduce((n, kind) => n + sizes[kind], 0),
    takes: (place) => kinds.includes(kindAt(place)) && takes(place),
  });
  const kinds = Array.from({ length: KINDS }, (_, kind) => kind).filter((kind) => !ask.hidden.has(nameOf(kind)));
  let parts;
  if (ask.sort === 'level') {
    const order = ask.dir === 1 ? [...kinds].reverse() : kinds;
    parts = order.flatMap((kind) => files.map((one) => part(one, [kind], true)));
  } else {
    const oldest = ask.sort === 'time' && ask.dir === 1;
    parts = (oldest ? [...files].reverse() : files).map((one) => part(one, kinds, !oldest));
  }
  parts = parts.filter(({ size }) => size);
  const total = parts.reduce((n, { size }) => n + size, 0);
  // in their order of severity
  const present = [...LEVELS, 'other'].filter((level) => levels.has(level));
  return { parts, total, levels: present, newer, end };
}

/**
 * Some entries of a part, in its order.
 *
 * Args:
 *   part (object): the part (listOf).
 *   search (object|null): the search.
 *   from (number): how many are left out before them.
 *   count (number): how many.
 *
 * Returns:
 *   Promise<object[]>: { id, time, level, message, request }.
 *
 * Raises:
 *   Error: the file could not be read.
 */
async function entriesOf(part, search, from, count) {
  // step 1 : where they start
  // (zipped since the list was made : the same text, at the same places)
  const file = Log.fileFor(part.day) || part.file;
  const { places } = await readFile(file, search, true);
  const starts = [];
  let left = from;
  const step = part.newest ? -1 : 1;
  for (let i = part.newest ? places.length - 1 : 0; i >= 0 && i < places.length && starts.length < count; i += step) {
    if (!part.takes(places[i])) continue;
    if (left > 0) left -= 1;
    else starts.push(startOf(places[i]));
  }
  // step 2 : read, the file gone through once from the first to the last
  const read = new Map();
  const wanted = [...starts].sort((a, b) => a - b);
  const zipped = file.endsWith('.gz');
  for (let i = 0; i < wanted.length; ) {
    const before = i;
    await walk(file, wanted[i], (entry) => {
      if (entry.at === wanted[i]) read.set(wanted[i++], describeEntry(entry));
      return i < wanted.length && (zipped || wanted[i] - entry.at < JUMP_BYTES);
    });
    // it is no longer there
    if (i === before) break;
  }
  return starts.filter((at) => read.has(at)).map((at) => ({ id: `${part.day}_${at}`, ...read.get(at) }));
}

/**
 * A page of the entries.
 *
 * Args:
 *   ask (object): the question (readQuery).
 *   days (object): { from, to }, the first and the last day of the log's clock, '' for none.
 *   hour (number|undefined): only this hour of them.
 *   page (object): { limit, offset }, as the request gives them.
 *
 * Returns:
 *   Promise<object>: { total, levels (those there are), until (where the list ends : sent again, the
 *     list stays as it is), newer (the entries after until), limit, offset (the last page's when it is
 *     past the end), records ({ id, time, level, message, request }) }.
 *
 * Raises:
 *   Error: a file could not be read.
 */
export async function pageOf(ask, days, hour, page) {
  const { parts, total, levels, newer, end } = await listOf(ask, days, hour);
  const limit = Math.min(Math.max(parseInt(page.limit, 10) || 20, 1), MAX_PAGE);
  const asked = Math.max(parseInt(page.offset, 10) || 0, 0);
  const offset = asked < total ? asked : Math.max(Math.ceil(total / limit) - 1, 0) * limit;
  const records = [];
  let before = offset;
  for (const part of parts) {
    if (records.length >= limit) break;
    if (before >= part.size) {
      before -= part.size;
      continue;
    }
    records.push(...(await entriesOf(part, ask.search, before, limit - records.length)));
    before = 0;
  }
  const until = ask.until ? `${ask.until.day}_${ask.until.at}` : end;
  return { total, levels, until, newer, limit, offset, records };
}

/**
 * Every entry asked, in the order asked, for the download : some at a time, never all in memory.
 *
 * Args:
 *   ask (object): the question (readQuery).
 *   days (object): { from, to }, the first and the last day of the log's clock, '' for none.
 *   hour (number|undefined): only this hour of them.
 *
 * Yields:
 *   object: { id, time, level, message, request }.
 *
 * Raises:
 *   Error: a file could not be read.
 */
export async function* allOf(ask, days, hour) {
  // step 1 : where the list ends, once : what is written while it is read moves none of its entries
  const { end } = await listOf(ask, days, hour);
  const { parts } = await listOf({ ...ask, until: ask.until || untilOf(end) }, days, hour);
  // step 2 : its entries
  for (const part of parts) {
    const batch = part.file.endsWith('.gz') ? ZIPPED_BATCH : DOWNLOAD_BATCH;
    for (let from = 0; from < part.size; from += batch)
      yield* await entriesOf(part, ask.search, from, Math.min(batch, part.size - from));
  }
}
