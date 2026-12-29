/******************************************************************/
/*                                                                */
/*  The history of Observability > Resources > Compute, Memory    */
/*  and Network : what the server kept by the hour                */
/*  (server/src/lib/usageHistory.js), in the days of the user's   */
/*  time zone, and what some hours come to together. An hour's    */
/*  wall is its start on that zone's clock (Time.toWallClock).    */
/*                                                                */
/******************************************************************/
import { daysIn, hoursIn } from '@/lib/period';

const HOUR_MS = 60 * 60 * 1000;

/**
 * Some days, each with its hours.
 *
 * Args:
 *   hours (Array): { wall (Date), ... }, the oldest first.
 *   range (object): the days, { from, until } (Date, midnights on the same clock).
 *
 * Returns:
 *   Array: { at (Date, its midnight), end (Date, the next one), hours }, the oldest first.
 */
export function daysOf(hours, range) {
  const days = daysIn(range).map((at) => ({
    at,
    end: new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1),
    hours: [],
  }));
  const byDay = new Map(days.map((day) => [day.at.toDateString(), day]));
  for (const hour of hours) byDay.get(hour.wall.toDateString())?.hours.push(hour);
  return days;
}

/**
 * A day's hours, one with nothing too.
 *
 * Args:
 *   day (object): one of daysOf.
 *
 * Returns:
 *   Array: { at (Date, its start), hours (its rows : several nodes', or ways) }.
 */
export const hoursOf = (day) =>
  hoursIn(day.at).map((at) => ({ at, hours: day.hours.filter((hour) => hour.wall.getHours() === at.getHours()) }));

/**
 * The last day before another with something kept : the day before, or the one before the app was off.
 *
 * Args:
 *   days (Array): daysOf.
 *   day (object): the day.
 *
 * Returns:
 *   object|null: that day ; null with none.
 */
export function dayBefore(days, day) {
  return days.findLast((d) => d.at < day.at && d.hours.length) || null;
}

/**
 * A day's hours, or a period's, up to a time : one not over yet is not held against a whole one.
 *
 * Args:
 *   day (object): one of daysOf, or { at, hours } of a period.
 *   elapsed (number): the time since its start, in milliseconds.
 *
 * Returns:
 *   Array: the hours begun by then, each with its weight : how much of it had passed, 0 to 1.
 */
export function hoursUntil(day, elapsed) {
  return day.hours
    .map((hour) => ({ ...hour, weight: Math.min(1, (elapsed - (hour.wall - day.at)) / HOUR_MS) }))
    .filter((hour) => hour.weight > 0);
}

/**
 * What the requests of some hours come to.
 *
 * Args:
 *   hours (Array): { way, requests, failed, ended, ms, highestMs, weight (hoursUntil) }.
 *
 * Returns:
 *   object: in and out, each { requests, failed, averageMs and highestMs (the slowest one's), null when
 *     none was timed } ; requests and failed, both ways'.
 */
export function requestsIn(hours) {
  const sum = (way, key) =>
    hours.filter((h) => h.way === way).reduce((total, h) => total + h[key] * (h.weight ?? 1), 0);
  const of = (way) => {
    const ended = sum(way, 'ended');
    return {
      requests: Math.round(sum(way, 'requests')),
      failed: Math.round(sum(way, 'failed')),
      averageMs: ended ? Math.round(sum(way, 'ms') / ended) : null,
      highestMs: Math.max(0, ...hours.filter((h) => h.way === way).map((h) => h.highestMs || 0)) || null,
    };
  };
  const [incoming, outgoing] = [of('in'), of('out')];
  return {
    in: incoming,
    out: outgoing,
    requests: incoming.requests + outgoing.requests,
    failed: incoming.failed + outgoing.failed,
  };
}

/**
 * What the processor or the memory of some hours comes to.
 *
 * Args:
 *   hours (Array): { node, minutes, busyMinutes, cpu, memory, appMemory, weight (hoursUntil) }.
 *   key (string): cpu or memory.
 *
 * Returns:
 *   object|null: { average, highest (its highest minute), highestAt, busyMinutes (the busiest node's),
 *     minutes (the most a node measured), app (AnsibleForms' share of the memory), now (null for nodes that no longer say) } ; null without
 *     an hour.
 */
export function usageIn(hours, key) {
  if (!hours.length) return null;
  const minutesOf = (h) => h.minutes * (h.weight ?? 1);
  const minutes = hours.reduce((sum, h) => sum + minutesOf(h), 0);
  const average = (of) => hours.reduce((sum, h) => sum + of(h) * minutesOf(h), 0) / minutes;
  const top = hours.reduce((best, h) => (h[key].highest > best[key].highest ? h : best));
  // the most of a node
  const most = (of) => {
    const byNode = new Map();
    for (const h of hours) byNode.set(h.node, (byNode.get(h.node) || 0) + of(h) * (h.weight ?? 1));
    return Math.round(Math.max(...byNode.values()));
  };
  return {
    average: average((h) => h[key].average),
    highest: top[key].highest,
    highestAt: top[key].highestAt,
    busyMinutes: most((h) => h.busyMinutes),
    minutes: most((h) => h.minutes),
    app: average((h) => h.appMemory),
    now: hours.findLast((h) => h[key].now !== null)?.[key].now ?? null,
  };
}
