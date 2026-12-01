// A job's duration leaves out the time it was paused : it stands still while paused, and counts
// on from there once resumed.
import { describe, it, expect } from 'vitest';
import { durationSeconds } from '@/lib/jobTime';

const start = '2026-11-18T10:00:00Z';
const at = (s) => new Date(new Date(start).getTime() + s * 1000);

describe('the duration of a paused job', () => {
  it('stands still at its pause, whatever the clock says', () => {
    const j = { start, status: 'paused', ran_before_pause: 40 };
    expect(durationSeconds(j, at(60))).toBe(40);
    expect(durationSeconds(j, at(600))).toBe(40);
  });

  it('counts on without the time it was paused once resumed', () => {
    expect(durationSeconds({ start, status: 'running', paused_seconds: 300 }, at(400))).toBe(100);
    expect(durationSeconds({ start, end: at(500).toISOString(), status: 'success', paused_seconds: 300 })).toBe(200);
  });

  it('ended while paused : its run up to the pause', () => {
    expect(durationSeconds({ start, end: at(900).toISOString(), status: 'aborted', ran_before_pause: 40 })).toBe(40);
  });

  it('a job never paused as before', () => {
    expect(durationSeconds({ start, end: at(75).toISOString(), status: 'success' })).toBe(75);
    expect(durationSeconds({ start, status: 'running' }, at(30))).toBe(30);
  });
});
