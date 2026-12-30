// The server's log on its page (lib/serverLog.js) : every level has its colour, a long request id
// shows its first part. How its entries are read : server/tests/log-entries.test.mjs.
import { it, expect } from 'vitest';
import { LEVELS, shortRequest } from '@/lib/serverLog';

it('has a colour for every level, the most severe first', () => {
  expect(Object.keys(LEVELS).slice(0, 6)).toEqual(['emerg', 'alert', 'crit', 'error', 'warning', 'deprecated']);
  expect(Object.values(LEVELS).every(Boolean)).toBe(true);
});

it('shows the first part of a long request id', () => {
  expect(shortRequest('f69f02be-1c55-4a51-9a5e-0c2d8f0a1b2c')).toBe('f69f02be');
  expect(shortRequest('proxy-1234567890')).toBe('proxy-1234567890');
});
