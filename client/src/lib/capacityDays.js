/******************************************************************/
/*                                                                */
/*  The history of Observability > Connections > Runners and      */
/*  Builders : what some of their hours come to                   */
/*  (server/src/lib/capacityHistory.js), in the days of           */
/*  lib/usageDays.js.                                             */
/*                                                                */
/******************************************************************/
import { OUTCOMES } from '@/lib/insights';

/**
 * What some hours of a runner come to, or of all of them together.
 *
 * Args:
 *   hours (Array): { minutes, average, highest, highestAt, waiting, waitingMinutes, downMinutes, maxJobs, and how
 *     many jobs ended each way (OUTCOMES), weight (hoursUntil) }, one an hour, the oldest first.
 *
 * Returns:
 *   object: { minutes (those measured, 0 with none), average (the jobs that ran at once), highest, highestAt,
 *     maxJobs (its slots then, null when not known), waiting (the most), waitingMinutes, downMinutes (null when not known),
 *     finished, and how many ended each way }.
 */
export function capacityIn(hours) {
  const sum = (of) => hours.reduce((total, h) => total + of(h) * (h.weight ?? 1), 0);
  const minutes = sum((h) => h.minutes);
  const top = hours.reduce((best, h) => (h.minutes && (!best || h.highest > best.highest) ? h : best), null);
  const ended = Object.fromEntries(OUTCOMES.map((key) => [key, Math.round(sum((h) => h[key]))]));
  return {
    minutes: Math.round(minutes),
    average: minutes ? Math.round((sum((h) => h.average * h.minutes) / minutes) * 10) / 10 : 0,
    highest: top?.highest ?? 0,
    highestAt: top?.highestAt ?? null,
    maxJobs: top?.maxJobs ?? null,
    waiting: Math.max(0, ...hours.map((h) => h.waiting)),
    waitingMinutes: Math.round(sum((h) => h.waitingMinutes)),
    downMinutes: hours.some((h) => h.downMinutes !== null) ? Math.round(sum((h) => h.downMinutes || 0)) : null,
    ...ended,
    finished: Object.values(ended).reduce((total, n) => total + n, 0),
  };
}
