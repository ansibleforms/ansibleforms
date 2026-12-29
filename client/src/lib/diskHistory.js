/******************************************************************/
/*                                                                */
/*  The disk's last days (Observability > Resources > Storage),   */
/*  as its chart draws them (AppDayChart).                        */
/*                                                                */
/******************************************************************/
import { dayName, daysIn, periodAt } from '@/lib/period';

/**
 * The disk by day : every day kept, one the app was off with nothing. Today's is the disk as
 * it is now, whatever was kept last.
 *
 * Args:
 *   history (Array): the days kept, { day (YYYY-MM-DD), totalBytes, usedBytes, folders }.
 *   disk (object|null): the disk now, { totalBytes, usedBytes, folders } ; null when it cannot be read.
 *   kept (number): how many days are.
 *   now (Date): the present.
 *
 * Returns:
 *   Array: { at (Date, its midnight), used, free, total, folders }, in bytes, the oldest first.
 */
export function diskByDay(history, disk, kept, now = new Date()) {
  const measured = new Map((history || []).map((d) => [d.day, d]));
  if (disk) measured.set(dayName(now), disk);
  return daysIn(periodAt('kept', kept, now)).map((at) => {
    const { totalBytes = 0, usedBytes = 0, folders = [] } = measured.get(dayName(at)) || {};
    return { at, used: usedBytes, free: totalBytes - usedBytes, total: totalBytes, folders };
  });
}

/**
 * The last day measured before another, to compare with : the day before, or the one before the app
 * was off.
 *
 * Args:
 *   days (Array): diskByDay's.
 *   at (Date): the day, or the first one of a period.
 *
 * Returns:
 *   object|null: that day ; null with none.
 */
export function measuredBefore(days, at) {
  return days.findLast((d) => d.at < at && d.total) || null;
}
