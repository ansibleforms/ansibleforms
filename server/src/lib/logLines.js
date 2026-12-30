'use strict';
/******************************************************************/
/*                                                                */
/*  The lines of the server log's files (one a day) : what starts */
/*  an entry, and the last lines of an hour.                      */
/*                                                                */
/******************************************************************/
import fs from 'fs';
import zlib from 'zlib';
import { StringDecoder } from 'string_decoder';
import moment from 'moment-timezone';
import Log from '../models/log.model.js';
import logConfig from '../../config/log.config.js';

// how a text line starts : the clock, then the level, with or without its colour
// eslint-disable-next-line no-control-regex -- the colour codes are control characters
const TEXT_START = /^(\d{4}-\d{2}-\d{2}) (\d{2}):\d{2}:\d{2}(?::\d+)? (?:\x1b\[[\d;]*m)*([a-z]+): ?/;

/**
 * The day, the hour and the level of the entry a line starts.
 *
 * Args:
 *   line (string): the line, of either format (LOG_FORMAT).
 *
 * Returns:
 *   object|null: { day (YYYY-MM-DD) and hour (0 to 23), on the log's clock, level } ; null for a line of the entry above.
 */
export function entryStart(line) {
  const text = TEXT_START.exec(line);
  if (text) return { day: text[1], hour: Number(text[2]), level: text[3] };
  if (!line.startsWith('{')) return null;
  try {
    const { time, level, message } = JSON.parse(line);
    if (typeof level !== 'string' || message === undefined) return null;
    const at = moment.tz(time, logConfig.tz || 'UTC');
    return at.isValid() ? { day: at.format('YYYY-MM-DD'), hour: at.hour(), level } : null;
  } catch {
    // a message that only starts like json
    return null;
  }
}

/**
 * The last lines of an hour of a day's log, those of the entries that start in it.
 *
 * Args:
 *   lines (number): how many of its last lines.
 *   day (string): the day, YYYY-MM-DD.
 *   hour (number): the hour of the log's clock, 0 to 23.
 *
 * Returns:
 *   Promise<string|null>: the lines, each ended by a newline ; null when the day has no file.
 *
 * Raises:
 *   Error: the file could not be read.
 */
export async function linesOfHour(lines, day, hour) {
  // the lines of the hour among some, by the entry each belongs to
  let inHour = false;
  const kept = [];
  const keep = (line) => {
    const entry = entryStart(line);
    if (entry) inHour = entry.hour === hour;
    if (!inHour) return;
    kept.push(line);
    if (kept.length > lines * 2) kept.splice(0, kept.length - lines);
  };
  const text = () => kept.slice(-lines).map((line) => `${line}\n`).join('');

  // step 1 : the end of the day, enough when it starts before the hour (the present one, read again
  // and again)
  const tail = await Log.find(lines, day);
  if (tail === null) return null;
  const last = tail.split('\n').filter(Boolean);
  const first = last.map(entryStart).find(Boolean);
  if (first && first.hour < hour) {
    last.forEach(keep);
    return text();
  }

  // step 2 : else the whole day, a line at a time
  const file = Log.fileFor(day);
  if (!file) return null;
  let input = fs.createReadStream(file);
  if (file.endsWith('.gz')) {
    const zipped = input;
    input = zlib.createGunzip();
    zipped.on('error', (err) => input.destroy(err));
    zipped.pipe(input);
  }
  const decoder = new StringDecoder('utf8');
  let rest = '';
  for await (const chunk of input) {
    const parts = (rest + decoder.write(chunk)).split('\n');
    rest = parts.pop();
    parts.forEach(keep);
  }
  if (rest) keep(rest);
  return text();
}
