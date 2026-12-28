// The history of the Resources pages (lib/usageDays.js) : the hours kept, in days, and what they come to
import { describe, it, expect } from 'vitest';
import { capacityIn, dayBefore, daysOf, hoursOf, hoursUntil, requestsIn, usageIn } from '@/lib/usageDays';

const now = new Date(2026, 11, 27, 15, 30);
const wall = (day, hour) => new Date(2026, 11, day, hour);

describe('the days', () => {
  const days = daysOf([{ wall: wall(24, 9) }, { wall: wall(27, 0) }, { wall: wall(27, 14) }], now);

  it('are those of the period and the one before, each with its hours', () => {
    expect(days).toHaveLength(31);
    expect(days.at(-1).at).toEqual(wall(27, 0));
    expect(days.at(-1).hours).toHaveLength(2);
    expect(days[0].at).toEqual(new Date(2026, 10, 27));
  });

  it('compare with the last one that has something', () => {
    expect(dayBefore(days, days.at(-1)).at).toEqual(wall(24, 0));
    expect(dayBefore(days, days.at(-4))).toBeNull();
  });

  it('have a slot for each hour', () => {
    const slots = hoursOf(days.at(-1));
    expect(slots).toHaveLength(24);
    expect(slots.filter((s) => s.hours.length).map((s) => s.at.getHours())).toEqual([0, 14]);
  });

  it('up to a time : the hour under way counts for its part, a later one not at all', () => {
    const day = { at: wall(26, 0), hours: [14, 15, 16].map((h) => ({ wall: wall(26, h) })) };
    expect(hoursUntil(day, now - wall(27, 0)).map((h) => h.weight)).toEqual([1, 0.5]);
    expect(hoursUntil(day, Infinity).map((h) => h.weight)).toEqual([1, 1, 1]);
  });
});

describe('what some hours come to', () => {
  it('the requests, each way and together', () => {
    const hour = (way, requests, failed, ended, ms, more) => ({ way, requests, failed, ended, ms, ...more });
    expect(
      requestsIn([
        hour('in', 10, 1, 10, 100, { highestMs: 40 }),
        hour('in', 10, 0, 10, 300, { weight: 0.5, highestMs: 90 }),
        hour('out', 3, 3, 0, 0),
      ]),
    ).toEqual({
      in: { requests: 15, failed: 1, averageMs: 17, highestMs: 90 },
      out: { requests: 3, failed: 3, averageMs: null, highestMs: null },
      requests: 18,
      failed: 4,
    });
  });

  it('the processor : by the minutes measured, the highest of all, the busiest node', () => {
    const hour = (node, minutes, average, highest, busyMinutes, present = null) => ({
      ...{ node, minutes, busyMinutes, appMemory: 2 },
      cpu: { average, highest, highestAt: `${node}${highest}`, now: present },
    });
    expect(usageIn([hour('a', 60, 10, 50, 1, 7), hour('b', 20, 50, 95, 5), hour('a', 0, 0, 40, 1)], 'cpu')).toEqual({
      ...{ average: 20, highest: 95, highestAt: 'b95', busyMinutes: 5, minutes: 60, app: 2, now: 7 },
    });
    expect(usageIn([], 'cpu')).toBeNull();
  });
});

describe("what a runner's hours come to", () => {
  const hour = (more) => ({
    ...{
      minutes: 60,
      average: 1,
      highest: 2,
      highestAt: 'x',
      waiting: 0,
      waitingMinutes: 0,
      downMinutes: null,
      maxJobs: 4,
    },
    ...{ succeeded: 0, failed: 0, aborted: 0, rejected: 0, abandoned: 0 },
    ...more,
  });

  it('the most with the slots it had then, the rest added up', () => {
    const busy = hour({ average: 3, highest: 6, highestAt: 'y', waiting: 2, waitingMinutes: 5, maxJobs: 6, failed: 1 });
    expect(capacityIn([hour({ succeeded: 3 }), busy, hour({ downMinutes: 7 })])).toMatchObject({
      ...{
        minutes: 180,
        average: 1.7,
        highest: 6,
        highestAt: 'y',
        maxJobs: 6,
        waiting: 2,
        waitingMinutes: 5,
        downMinutes: 7,
      },
      ...{ succeeded: 3, failed: 1, finished: 4 },
    });
  });

  it('jobs only, before anything was measured, and nothing at all', () => {
    const early = hour({ minutes: 0, highest: 0, highestAt: null, maxJobs: null, succeeded: 2 });
    expect(capacityIn([early])).toMatchObject({ minutes: 0, highestAt: null, maxJobs: null, finished: 2 });
    expect(capacityIn([])).toMatchObject({ minutes: 0, average: 0, waiting: 0, downMinutes: null, finished: 0 });
  });

  it('an hour under way counts for its part', () => {
    expect(capacityIn([hour({ succeeded: 10, weight: 0.5 })])).toMatchObject({
      minutes: 30,
      succeeded: 5,
      finished: 5,
    });
  });
});
