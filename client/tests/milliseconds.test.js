// A time in milliseconds in words (lib/milliseconds.js).
import { describe, it, expect } from 'vitest';
import { formatMilliseconds } from '@/lib/milliseconds';

describe('a time in milliseconds', () => {
  it('is in milliseconds, in seconds, then a duration', () => {
    expect(formatMilliseconds(0, 'en')).toBe('0 ms');
    expect(formatMilliseconds(45, 'en')).toBe('45 ms');
    expect(formatMilliseconds(1240, 'en')).toBe('1.2 s');
    expect(formatMilliseconds(1240, 'de')).toBe('1,2 s');
    expect(formatMilliseconds(59990, 'en')).toBe('1m 00s');
    expect(formatMilliseconds(125000, 'en')).toBe('2m 05s');
  });

  it('is a dash for none', () => {
    expect(formatMilliseconds(null, 'en')).toBe('–');
    expect(formatMilliseconds(undefined, 'en')).toBe('–');
  });
});
