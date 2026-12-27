/******************************************************************/
/*                                                                */
/*  The disk's last days (Observability > Resources > Storage),   */
/*  as its chart draws them (AppDayChart).                        */
/*                                                                */
/******************************************************************/
import { isoDay, todayPick } from '@/lib/datePick';
import { DEFAULT_PERIOD, periodStart } from '@/lib/insights';

/**
 * The disk by day : every day of the period, one the app was off with nothing. Today's is the disk as
 * it is now, whatever was kept last.
 *
 * Args:
 *   history (Array): the days kept, { day (YYYY-MM-DD), totalBytes, usedBytes, folders }.
 *   disk (object|null): the disk now, { totalBytes, usedBytes, folders } ; null when it cannot be read.
 *   now (Date): the present.
 *
 * Returns:
 *   Array: { at (Date, its midnight), used, free, total, folders }, in bytes, the oldest first.
 */
export function diskByDay(history, disk, now = new Date()) {
  const kept = new Map((history || []).map((d) => [d.day, d]));
  if (disk) kept.set(isoDay(todayPick(now)), disk);
  const start = periodStart(DEFAULT_PERIOD, now);
  return Array.from({ length: DEFAULT_PERIOD }, (_, i) => {
    const at = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const { totalBytes = 0, usedBytes = 0, folders = [] } = kept.get(isoDay(todayPick(at))) || {};
    return { at, used: usedBytes, free: totalBytes - usedBytes, total: totalBytes, folders };
  });
}

/**
 * The last day measured before another, to compare with : the day before, or the one before the app
 * was off.
 *
 * Args:
 *   days (Array): diskByDay's.
 *   at (Date|null): the day ; null for today.
 *
 * Returns:
 *   object|null: that day ; null with none.
 */
export function measuredBefore(days, at) {
  const until = +(at || days.at(-1).at);
  return days.findLast((d) => +d.at < until && d.total) || null;
}
