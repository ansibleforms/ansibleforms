/******************************************************************/
/*                                                                */
/*  The server's log as entries : its text (GET /api/v2/log) cut  */
/*  into what was logged, each with its time, its level, its      */
/*  message and the request it belongs to. Both of the server's   */
/*  formats (LOG_FORMAT, server/src/lib/logger.js) :              */
/*    text - 2026-12-28 22:42:45:4245 warning: ... [req <id>]     */
/*    json - one object a line : time, level, message, requestId  */
/*  A line that starts none (a stack trace, a message on several  */
/*  lines) belongs to the entry above it.                         */
/*                                                                */
/******************************************************************/
import ansiParse from '@/lib/AnsiParse';
import Time from '@/lib/Time';
import { PILL } from '@/lib/tableCells';

// the levels, the most severe first (server/src/lib/logger.js : syslog's, and deprecated, which
// ranks with a warning), each with its pill's colour
export const LEVELS = {
  emerg: PILL.red,
  alert: PILL.red,
  crit: PILL.red,
  error: PILL.red,
  warning: PILL.amber,
  deprecated: PILL.orange,
  // the ordinary ones : the more they matter, the stronger
  notice: PILL.blue,
  info: PILL.cyan,
  debug: PILL.grey,
};
const SEVERITY = Object.keys(LEVELS);

// how a text line starts : the wall clock on the server's log zone, the level. What follows the
// seconds is left out : the server writes the minute and the second again there
const TEXT_START = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?::\d+)? ([a-z]+): ?(.*)$/;
// the request at the end of a text entry
const REQUEST = /\s\[req ([^\]\s]+)\]$/;

/**
 * A line without its colour codes.
 *
 * Args:
 *   line (string): the line.
 *
 * Returns:
 *   string: its text.
 */
function plainLine(line) {
  if (!line.includes('\x1b')) return line;
  return ansiParse(line)
    .map((part) => part.text)
    .join('');
}

/**
 * The entry a json line holds, if it is one.
 *
 * Args:
 *   line (string): the line.
 *
 * Returns:
 *   object|null: the entry started, null for any other line.
 */
function jsonStart(line) {
  if (!line.startsWith('{')) return null;
  try {
    const data = JSON.parse(line);
    if (!data || typeof data.level !== 'string' || data.message === undefined) return null;
    const message = typeof data.message === 'string' ? data.message : JSON.stringify(data.message);
    return {
      time: String(data.time || ''),
      wall: '',
      level: data.level,
      message,
      requestId: String(data.requestId || ''),
      lines: [JSON.stringify(data, null, 2)],
    };
  } catch {
    // a message that only starts like json
    return null;
  }
}

/**
 * The entry a text line starts, if it starts one.
 *
 * Args:
 *   line (string): the line, without its colours.
 *
 * Returns:
 *   object|null: the entry started, null for a line of the entry above.
 */
function textStart(line) {
  const m = TEXT_START.exec(line);
  if (!m || !SEVERITY.includes(m[3])) return null;
  return { time: '', wall: `${m[1]} ${m[2]}`, level: m[3], message: m[4], requestId: '', lines: [line] };
}

/**
 * The entries of a log's text, in the order they were written.
 *
 * Args:
 *   text (string): the log, as the server sends it.
 *
 * Returns:
 *   object[]: { key, order, time (ISO, of a json line), wall (the clock of the server's zone, of a
 *     text line), level, message (all its lines), requestId, raw (all of it, without colours) }.
 *     The lines before the first entry (the log is cut to its last lines) are one without a time.
 */
export function parseLog(text) {
  // ------------------------------------------------------------------
  // Step 1 : the lines, each starting an entry or added to the one above
  // ------------------------------------------------------------------
  const entries = [];
  let last = null;
  for (const written of String(text || '').split(/\r?\n/)) {
    const line = plainLine(written);
    const start = jsonStart(line) || textStart(line);
    if (start) {
      last = start;
      entries.push(start);
    } else if (last) {
      last.lines.push(line);
    } else if (line.trim()) {
      last = { time: '', wall: '', level: '', message: line, requestId: '', lines: [line] };
      entries.push(last);
    }
  }
  // ------------------------------------------------------------------
  // Step 2 : each entry whole ; its key is its text, counted when it was logged more than once,
  // so a row keeps its own while newer entries come
  // ------------------------------------------------------------------
  const seen = new Map();
  return entries.map(({ lines, ...entry }, order) => {
    const raw = lines.join('\n').trimEnd();
    const request = entry.requestId ? null : REQUEST.exec(raw);
    const times = (seen.get(raw) || 0) + 1;
    seen.set(raw, times);
    // the lines after its first one are a text entry's own, a json one has them all in its message
    const message = (entry.time ? entry.message : [entry.message, ...lines.slice(1)].join('\n'))
      .trimEnd()
      .replace(REQUEST, '');
    return {
      ...entry,
      message,
      requestId: entry.requestId || request?.[1] || '',
      raw,
      order,
      key: `${times}/${raw}`,
    };
  });
}

/**
 * An entry's time as the app writes every time : in the user's zone, with its name.
 *
 * Args:
 *   entry (object): the entry (parseLog).
 *   zone (string): the zone a text line's clock is on (LOG_TZ) ; '' when it is not known.
 *
 * Returns:
 *   string: the time ; as the server wrote it when its zone is not known, '' for none.
 */
export function entryTime(entry, zone) {
  if (entry.time) return Time.format(entry.time);
  if (!entry.wall) return '';
  const [day, time] = entry.wall.split(' ');
  if (zone) {
    try {
      const [year, month, date] = day.split('-').map(Number);
      return Time.format(Time.fromWallClock(new Date(year, month - 1, date, ...time.split(':').map(Number)), zone));
    } catch {
      // a zone this browser does not know
    }
  }
  return Time.wallClock(day, time);
}

/**
 * How severe a level is, for the order of its column.
 *
 * Args:
 *   level (string): the level.
 *
 * Returns:
 *   number: 0 for the least severe (debug) and up ; -1 for none.
 */
export function severityOf(level) {
  const at = SEVERITY.indexOf(level);
  return at < 0 ? -1 : SEVERITY.length - 1 - at;
}

/**
 * A request's id as its line shows it : the first part of a long one (a UUID), whole otherwise.
 *
 * Args:
 *   id (string): the id.
 *
 * Returns:
 *   string: what is shown.
 */
export function shortRequest(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id) ? id.slice(0, 8) : id;
}
