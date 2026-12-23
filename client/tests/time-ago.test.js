// A moment as a while ago (lib/timeAgo.js)
import { describe, expect, it } from 'vitest';
import { timeAgo } from '@/lib/timeAgo';

describe('a moment as a while ago', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const before = (seconds) => timeAgo(new Date(now - seconds * 1000).toISOString(), 'en', now);

  it('in the largest unit that says it, never in the future', () => {
    expect([before(20), before(120), before(7200), before(3 * 86400), before(90 * 86400)]).toEqual([
      '20 seconds ago',
      '2 minutes ago',
      '2 hours ago',
      '3 days ago',
      '3 months ago',
    ]);
    expect(before(-5)).toBe('now');
    expect(timeAgo('no date', 'en', now)).toBe('');
  });
});
