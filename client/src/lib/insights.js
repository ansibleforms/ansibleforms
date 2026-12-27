/******************************************************************/
/*                                                                */
/*  Observability > Insights : the periods its pages offer, the   */
/*  moment one starts, and what a period counted by day           */
/*  (AppInsight).                                                 */
/*                                                                */
/******************************************************************/
import { STATUS_TONE } from '@/lib/tableCells';

// the periods, in days, today among them ; the one a page opens on
export const PERIODS = [7, 30, 90];
export const DEFAULT_PERIOD = 30;
// how a run ends, from the bottom of a day's bar to its top
export const OUTCOMES = ['failed', 'succeeded', 'aborted', 'rejected', 'abandoned'];

/**
 * What some forms' runs come to together.
 *
 * Args:
 *   forms (Array): the forms (GET /api/v2/system/statistics).
 *
 * Returns:
 *   object: { runs, succeeded, failed, seconds, timed, waited, waits }.
 */
export function totalOf(forms) {
  const sum = { runs: 0, succeeded: 0, failed: 0, seconds: 0, timed: 0, waited: 0, waits: 0 };
  for (const form of forms) for (const key of Object.keys(sum)) sum[key] += form[key];
  return sum;
}

/**
 * The parts of the runs' chart (AppDayChart) : how they end, each in its badge's colour in the jobs list.
 *
 * Args:
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Array: { key, label, tone }.
 */
export function outcomeParts(t) {
  return OUTCOMES.map((key) => ({
    key,
    // (the statistics have a word of their own for the first two ; the others' is the jobs list's)
    label: t(['failed', 'succeeded'].includes(key) ? `statisticsPage.${key}` : `jobs.menu.${key}`),
    tone: STATUS_TONE[key === 'succeeded' ? 'success' : key],
  }));
}

/**
 * The period an address asks for (?days=7).
 *
 * Args:
 *   value (any): the address's word.
 *
 * Returns:
 *   number: one of PERIODS, DEFAULT_PERIOD for any other.
 */
export function periodFrom(value) {
  const days = Number(value);
  return PERIODS.includes(days) ? days : DEFAULT_PERIOD;
}

/**
 * When a period starts : the first of its days at midnight, by the browser's calendar.
 *
 * Args:
 *   days (number): the days, today among them.
 *   now (Date): the moment it ends.
 *
 * Returns:
 *   Date: the start.
 */
export function periodStart(days, now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
}

/**
 * What a period counted, by day : every day of it, those with nothing at zero.
 *
 * Args:
 *   items (Array): { at (ISO), and a count for each key }, an hour's or a single event's.
 *   keys (Array): what is counted (the runs' OUTCOMES).
 *   days (number): the period.
 *   now (Date): the moment it ends.
 *
 * Returns:
 *   Array: { at (Date, its midnight), a count for each key, total }, the oldest first.
 */
export function countsByDay(items, keys, days, now = new Date()) {
  const start = periodStart(days, now);
  const out = Array.from({ length: days }, (_, i) => ({
    at: new Date(start.getFullYear(), start.getMonth(), start.getDate() + i),
    ...Object.fromEntries(keys.map((key) => [key, 0])),
    total: 0,
  }));
  // (by the calendar and not by 24 hours : a day the clocks change has 23 or 25)
  const byDay = new Map(out.map((day) => [day.at.toDateString(), day]));
  for (const item of items) {
    const day = byDay.get(new Date(item.at).toDateString());
    if (!day) continue;
    for (const key of keys) {
      day[key] += item[key] || 0;
      day.total += item[key] || 0;
    }
  }
  return out;
}

/**
 * The top of a chart of counts : the first round even number its highest one fits under, so its
 * middle is whole too.
 *
 * Args:
 *   highest (number): the highest count.
 *
 * Returns:
 *   number: 2, 4, 10, 20, 40, 100 ...
 */
export function chartTop(highest) {
  for (let unit = 1; ; unit *= 10) {
    for (const step of [2, 4, 6, 10]) if (highest <= step * unit) return step * unit;
  }
}

/**
 * The share of the runs that succeeded, out of those that succeeded or failed.
 *
 * Args:
 *   row (object): { succeeded, failed }.
 *
 * Returns:
 *   number|null: 0 to 1, null when none did either.
 */
export function successRate({ succeeded, failed }) {
  return succeeded + failed ? succeeded / (succeeded + failed) : null;
}

/**
 * The period before one, as long and up to the same time of its last day : today, not over yet, is
 * not held against a whole day.
 *
 * Args:
 *   days (number): the period.
 *   now (Date): the moment it ends.
 *
 * Returns:
 *   object: { from, to } (Date).
 */
export function periodBefore(days, now = new Date()) {
  const to = new Date(now);
  to.setDate(to.getDate() - days);
  return { from: periodStart(2 * days, now), to };
}

/**
 * How a figure moved since the period before.
 *
 * Args:
 *   figure (object): { now, before (numbers, null for none), rate (a share, 0 to 1), better ('up' or
 *     'down', when one of them is), fine (a percentage to a tenth : a disk moves little in a day) }.
 *
 * Returns:
 *   object|null: { by, unit, tone } : by, as shown : 'points' of a share, 'percent' (0.12), or a
 *     'count' from none ; tone, 'good', 'bad' or '' ; null with nothing to compare.
 */
export function figureChange({ now, before, rate = false, better = '', fine = false }) {
  if (now === null || now === undefined || before === null || before === undefined) return null;
  let by;
  let unit;
  if (rate) {
    unit = 'points';
    by = Math.round((now - before) * 1000) / 10;
  } else if (before) {
    unit = 'percent';
    const steps = fine ? 1000 : 100;
    by = Math.round(((now - before) / before) * steps) / steps;
  } else {
    unit = now ? 'count' : 'percent';
    by = now;
  }
  const tone = !by || !better ? '' : by > 0 === (better === 'up') ? 'good' : 'bad';
  return { by, unit, tone };
}
