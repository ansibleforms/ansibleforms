// What the History button of a form says (lib/formHistory.js).
import { describe, expect, it } from 'vitest';
import { successShare, usualTime } from '@/lib/formHistory';

const t = (key, values) => [key.split('.')[1], ...Object.values(values || {})].join(' ');

describe('the usual time', () => {
  it('is said to the minute', () => {
    expect(usualTime(null, t)).toBe('–');
    expect(usualTime(0, t)).toBe('lessThanMinute');
    expect(usualTime(59, t)).toBe('lessThanMinute');
    expect(usualTime(360, t)).toBe('aboutMinutes 6');
    // never 60 minutes
    expect(usualTime(3590, t)).toBe('aboutHours 1');
    expect(usualTime(4800, t)).toBe('aboutTime 1 20');
  });
});

describe('the success rate', () => {
  it('says the share and the runs, never all while one failed', () => {
    expect(successShare({ runs: 0, succeeded: 0, days: 30 }, t)).toBe('–');
    expect(successShare({ runs: 33, succeeded: 32, days: 30 }, t)).toBe('share 97 32 33 30');
    // kept for ever : no days named
    expect(successShare({ runs: 33, succeeded: 32, days: 0 }, t)).toBe('shareEver 97 32 33');
    expect(successShare({ runs: 1000, succeeded: 999, days: 30 }, t)).toBe('share 99 999 1000 30');
    expect(successShare({ runs: 1000, succeeded: 1, days: 30 }, t)).toBe('share 1 1 1000 30');
  });
});
