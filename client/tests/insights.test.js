// Observability > Insights (lib/insights.js) : how a figure moved, the chart's scale and the success rate.
import { describe, it, expect } from 'vitest';
import { chartTop, figureChange, successRate } from '@/lib/insights';

describe('a figure', () => {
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
