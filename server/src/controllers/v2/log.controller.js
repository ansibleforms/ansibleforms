'use strict';
import Log from '../../models/log.model.js';
import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import logConfig from '../../../config/log.config.js';
import { linesOfHour } from '../../lib/logLines.js';

/**
 * The lines a request is answered : the lines it asks, at most LOG_VIEW_LINES (the Logs page's
 * setting, 1000 by default), and LOG_VIEW_LINES when it asks none or no whole number of at
 * least 1. So no request can make the server read the whole day's file : that is the download.
 *
 * Args:
 *   asked (string|undefined): query.lines.
 *   limit (number): LOG_VIEW_LINES.
 *
 * Returns:
 *   number: the lines to read.
 */
export function linesToRead(asked, limit) {
  const text = String(asked ?? '').trim();
  const n = /^\d+$/.test(text) ? Number(text) : 0;
  return n >= 1 ? Math.min(n, limit) : limit;
}

/**
 * The day a request asks : its `date` query (YYYY-MM-DD, a real calendar day), today when it
 * asks none. Anything else (another form, a day that does not exist, a repeated parameter) is
 * refused : a path is only ever built from a checked day.
 *
 * Args:
 *   asked (any): query.date.
 *
 * Returns:
 *   string|null: the day, null when the value is no day.
 */
export function dayToRead(asked) {
  if (asked === undefined || asked === '') return Log.today();
  return Log.isDate(asked) ? asked : null;
}

/**
 * The range of days a request asks : its `from` and `to` queries, each a day or left out.
 *
 * Args:
 *   query (object): the request's query.
 *
 * Returns:
 *   object|null|undefined: { from, to } ('' for one left out) ; undefined when it asks no range ;
 *     null when one of them is no day.
 */
export function rangeToRead(query) {
  const given = (value) => value !== undefined && value !== '';
  if (!given(query.from) && !given(query.to)) return undefined;
  const range = {};
  for (const key of ['from', 'to']) {
    if (given(query[key]) && !Log.isDate(query[key])) return null;
    range[key] = given(query[key]) ? query[key] : '';
  }
  return range;
}

/**
 * The hour a request asks of its day : its `hour` query, a whole number from 0 to 23.
 *
 * Args:
 *   query (object): the request's query.
 *   range (object|null|undefined): its days (rangeToRead), a single one for an hour.
 *
 * Returns:
 *   number|null|undefined: the hour ; undefined when it asks none ; null when it is none, or not of
 *     a single day.
 */
export function hourToRead(query, range) {
  if (query.hour === undefined || query.hour === '') return undefined;
  if (typeof query.hour !== 'string' || !/^\d{1,2}$/.test(query.hour) || Number(query.hour) > 23) return null;
  return range?.from && range.from === range.to ? Number(query.hour) : null;
}

/**
 * The last lines of a day's log (Observability > Logs reads today's every 2 seconds, another day once).
 *
 * A day without a file is an empty log, not a failure : today's is only made by the first line
 * logged today (just after midnight, or on a quiet server, it is not there yet), and a day past
 * may have been swept by LOG_RETENTION_DAYS. Answered with no lines (200) and the header
 * X-Log-Missing: true, so the page says there is no log for that day, and keeps following today's
 * until its lines come, where a 500 made it stop reading. The body stays the log's text, as it
 * always was, so a script reading it is not broken. Every answer names the day it read in
 * X-Log-Date : the page following today learns the server's today (its local date, which the
 * files are named after, may not be the browser's), and moves on with it at midnight.
 *
 * Args:
 *   req (object): the request ; query.lines, how many lines (LOG_VIEW_LINES by default, and at
 *     most) ; query.date, the day (YYYY-MM-DD, today by default) ; query.from and query.to, the
 *     first and last day of several instead, their last lines as one log (X-Log-Date is then the
 *     newest day that has a file) ; query.hour, with the same day as both, only that hour of it
 *     (0 to 23).
 *   res (object): the response ; 400 for a date that is no day, or an hour that is none.
 */
const get = async function(req, res) {
  try {
    // step 1 : the day, or the days, checked before anything is read
    const range = rangeToRead(req.query);
    const date = range === undefined ? dayToRead(req.query.date) : null;
    const hour = hourToRead(req.query, range);
    if ((!date && !range) || hour === null) {
      return res.status(400).json(RestResult.error(i18n.t(req, 'resources.invalidLogDate')));
    }
    // the lines asked, at most the Logs page's setting (LOG_VIEW_LINES) ; none asked, that many
    const lines = linesToRead(req.query.lines, logConfig.viewLines);
    // step 2 : its last lines ; no file for that day, an empty log said missing
    const days = range ? await Log.datesIn(range.from, range.to) : [date];
    const read = (day) => (hour === undefined ? Log.findAcross(lines, days) : linesOfHour(lines, day, hour));
    const log = !range ? await Log.find(lines, date) : days.length ? await read(days[0]) : null;
    if (days.length) res.set('X-Log-Date', days[days.length - 1]);
    // the zone its times are written in (LOG_TZ), so the page shows them in the reader's
    if (logConfig.tz) res.set('X-Log-Timezone', logConfig.tz);
    if (log === null) {
      res.set('X-Log-Missing', 'true');
      return res.json(RestResult.single(''));
    }
    res.json(RestResult.single(log));
  } catch(err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'resources.failedGetLog'), err.toString()));
  }
};

/**
 * The days that have a log file (plain or zipped), the newest first : the years the Logs page
 * offers, and which days of them have something to show.
 *
 * Args:
 *   req (object): the request.
 *   res (object): the response ; a list of YYYY-MM-DD.
 */
const dates = async function(req, res) {
  try {
    res.json(RestResult.list(await Log.dates()));
  } catch(err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'resources.failedGetLog'), err.toString()));
  }
};

/**
 * Downloads a day's log file : its plain .log, or its zipped .log.gz as it is.
 *
 * Args:
 *   req (object): the request ; query.date, the day (YYYY-MM-DD, today by default).
 *   res (object): the response ; 400 for a date that is no day, 404 when the day has no file.
 */
const download = function(req, res) {
  // step 1 : the day, checked before a path is built from it
  const date = dayToRead(req.query.date);
  if (!date) {
    return res.status(400).json(RestResult.error(i18n.t(req, 'resources.invalidLogDate')));
  }
  // step 2 : its file, or why there is none
  try {
    const file = Log.getFileName(date);
    res.download(file);
  } catch(err) {
    res.status(404).json(RestResult.error(i18n.t(req, 'resources.logNotFound'), err.toString()));
  }
};

export default {
  get,
  dates,
  download
};
