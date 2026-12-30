// The history of the runners and the builders (lib/capacityDays.js) : what some of their hours come to
import { describe, it, expect } from 'vitest';
import { capacityIn } from '@/lib/capacityDays';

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
