/******************************************************************/
/*                                                                */
/*  Observability > Insights : what the runs of a period come to, */
/*  the scale of a chart and how a figure moved since the period  */
/*  before. (The periods : lib/period.js.)                        */
/*                                                                */
/******************************************************************/
import { STATUS_TONE } from '@/lib/tableCells';

// how a run ends, from the bottom of a day's bar to its top
export const OUTCOMES = ['failed', 'succeeded', 'aborted', 'rejected', 'abandoned'];

/**
 * What some forms' runs come to together.
 *
 * Args:
 *   forms (Array): the forms (GET /api/v2/system/form-runs).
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
