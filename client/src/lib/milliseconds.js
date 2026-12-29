/******************************************************************/
/*                                                                */
/*  A time too short for a duration in whole seconds (jobTime.js) */
/*  in words : what a request or a git pull takes.                */
/*                                                                */
/******************************************************************/
import { formatDuration } from '@/lib/jobTime';

/**
 * How long something short took.
 *
 * Args:
 *   ms (number|null): the time, in milliseconds.
 *   locale (string): the language of its number.
 *
 * Returns:
 *   string: 45 ms, 1.2 s, 2m 05s from a minute on, or an en dash for none.
 */
export function formatMilliseconds(ms, locale) {
  if (ms === null || ms === undefined) return '–';
  if (ms >= 59950) return formatDuration(Math.round(ms / 1000));
  const number = (n) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(n);
  return ms < 1000 ? `${number(Math.round(ms))} ms` : `${number(ms / 1000)} s`;
}
