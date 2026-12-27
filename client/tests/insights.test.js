// Observability > Insights (lib/insights.js) : the period an address asks for and when it starts, the
// runs added up by the browser's days, the chart's scale and the success rate.
import { describe, it, expect } from 'vitest';
import {
  OUTCOMES,
  chartTop,
  figureChange,
  periodBefore,
  periodFrom,
  periodStart,
  countsByDay,
  successRate,
} from '@/lib/insights';

const now = new Date(2026, 11, 27, 15, 30);

describe('the period', () => {
  it('is one of those offered, 30 days for any other', () => {
    expect(periodFrom('7')).toBe(7);
    expect(periodFrom(undefined)).toBe(30);
    expect(periodFrom('12')).toBe(30);
  });

  it('starts at midnight, today among its days', () => {
    expect(periodStart(7, now)).toEqual(new Date(2026, 11, 21));
  });
});

describe('what a period counted by day', () => {
  it('has every day, each with the counts of its hours', () => {
    const at = (day, hour) => new Date(2026, 11, day, hour).toISOString();
    const none = { succeeded: 0, failed: 0, aborted: 0, rejected: 0, abandoned: 0 };
    const days = countsByDay(
      [
        { at: at(21, 0), ...none, succeeded: 2 },
        { at: at(21, 23), ...none, succeeded: 1, failed: 1, aborted: 1 },
        { at: at(27, 15), ...none, failed: 3 },
        // before the period : left out
        { at: at(20, 23), ...none, succeeded: 9 },
      ],
      OUTCOMES,
      7,
      now,
    );
    expect(days).toHaveLength(7);
    expect(days[0]).toMatchObject({ succeeded: 3, failed: 1, aborted: 1, abandoned: 0, total: 5 });
    expect(days[1].total).toBe(0);
    expect(days[6]).toMatchObject({ failed: 3, total: 3 });
  });
});

describe('the period before', () => {
  it('is as long, up to the same time of its last day', () => {
    const { from, to } = periodBefore(7, new Date(2026, 11, 27, 15, 30));
    expect(from).toEqual(new Date(2026, 11, 14));
    expect(to).toEqual(new Date(2026, 11, 20, 15, 30));
  });

  it('says how a figure moved, and whether that is good', () => {
    expect(figureChange({ now: 356, before: 318 })).toEqual({ by: 0.12, unit: 'percent', tone: '' });
    expect(figureChange({ now: 5, before: 10, better: 'down' })).toEqual({ by: -0.5, unit: 'percent', tone: 'good' });
    expect(figureChange({ now: 0.643, before: 0.8, rate: true, better: 'up' })).toEqual({
      by: -15.7,
      unit: 'points',
      tone: 'bad',
    });
    expect(figureChange({ now: 1004, before: 1000 }).by).toBe(0);
    expect(figureChange({ now: 1004, before: 1000, fine: true }).by).toBe(0.004);
    // from none : how many, as no share of nothing says it
    expect(figureChange({ now: 4, before: 0, better: 'down' })).toEqual({ by: 4, unit: 'count', tone: 'bad' });
    expect(figureChange({ now: 0, before: 0, better: 'down' })).toEqual({ by: 0, unit: 'percent', tone: '' });
    expect(figureChange({ now: 4, before: null })).toBeNull();
    expect(figureChange({ now: null, before: 3 })).toBeNull();
  });
});

describe('the figures', () => {
  it('the scale ends on a round even number', () => {
    expect([0, 2, 3, 5, 7, 11, 21, 45, 61].map(chartTop)).toEqual([2, 2, 4, 6, 10, 20, 40, 60, 100]);
  });

  it('the success rate leaves the stopped runs out', () => {
    expect(successRate({ succeeded: 3, failed: 1, aborted: 6 })).toBe(0.75);
    expect(successRate({ succeeded: 0, failed: 0, rejected: 2 })).toBeNull();
  });
});
