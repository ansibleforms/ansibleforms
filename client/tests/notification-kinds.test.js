// lib/jobNotifications.js : the kinds of desktop notification chosen in Profile > Notifications -
// which ended or waiting jobs are told, and how the choice is kept in this browser.
import { describe, it, expect, beforeEach } from 'vitest';
import { shouldTell, notificationKinds, saveNotificationKinds, DEFAULT_KINDS } from '@/lib/jobNotifications';

const job = (status, extra = {}) => ({ id: 1, status, ...extra });
const kinds = (over = {}) => ({ ...DEFAULT_KINDS, ...over });

describe('which jobs are told', () => {
  it('by default : every end of a job of mine, planned or not, and the approvals', () => {
    expect(shouldTell(job('success'), 'ended')).toBe(true);
    expect(shouldTell(job('failed', { schedule_id: 4 }), 'ended')).toBe(true);
    expect(shouldTell(job('approve'), 'approve')).toBe(true);
  });

  it('Jobs I launched end off : my own launches quiet, my planned jobs still told', () => {
    const k = kinds({ ended: false });
    expect(shouldTell(job('success'), 'ended', k)).toBe(false);
    expect(shouldTell(job('success', { schedule_id: 4 }), 'ended', k)).toBe(true);
  });

  it('My scheduled jobs off : a job a schedule launched is quiet, mine still told', () => {
    const k = kinds({ planned: false });
    expect(shouldTell(job('failed', { schedule_id: 4 }), 'ended', k)).toBe(false);
    expect(shouldTell(job('failed', { schedule_id: null }), 'ended', k)).toBe(true);
  });

  it('Only failed jobs : a success is quiet, every other end is told', () => {
    const k = kinds({ failedOnly: true });
    expect(shouldTell(job('success'), 'ended', k)).toBe(false);
    for (const s of ['warning', 'failed', 'aborted', 'rejected', 'abandoned'])
      expect(shouldTell(job(s), 'ended', k)).toBe(true);
  });

  it('Jobs waiting for my approval off : approvals quiet, ends still told', () => {
    const k = kinds({ approve: false });
    expect(shouldTell(job('approve'), 'approve', k)).toBe(false);
    expect(shouldTell(job('success'), 'ended', k)).toBe(true);
  });
});

describe('the choice kept in this browser', () => {
  beforeEach(() => localStorage.clear());

  it('nothing kept yet : the defaults, as before the kinds existed', () => {
    expect(notificationKinds()).toEqual(DEFAULT_KINDS);
  });

  it('kept and read back ; a kind never kept takes its default', () => {
    saveNotificationKinds({ ended: false, failedOnly: true });
    expect(notificationKinds()).toEqual({ ended: false, approve: true, failedOnly: true, planned: true });
  });

  it('a damaged value : the defaults', () => {
    localStorage.setItem('af_job_notifications_kinds', '{not json');
    expect(notificationKinds()).toEqual(DEFAULT_KINDS);
  });
});
