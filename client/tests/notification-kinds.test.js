// lib/jobNotifications.js : the kinds of desktop notification chosen in Profile > Notifications -
// which ended or waiting jobs are told (Jobs end, Jobs fail, Scheduled jobs end, each Off, My jobs
// or Anyone's jobs ; Jobs waiting for my approval), how the choice is kept in this browser, and how
// the choices made before the scopes are read.
import { describe, it, expect, beforeEach } from 'vitest';
import {
  shouldTell,
  notificationKinds,
  saveNotificationKinds,
  migrateKinds,
  wantsAllJobs,
  DEFAULT_KINDS,
  NOT_SUCCESS,
  SCOPES,
} from '@/lib/jobNotifications';
import { seesAllJobs } from '@/lib/jobActions';

const me = { username: 'ann', type: 'local' };
const mine = (status, extra = {}) => ({ id: 1, status, user: 'ann', user_type: 'local', ...extra });
const theirs = (status, extra = {}) => ({ id: 2, status, user: 'bob', user_type: 'local', ...extra });
// a recurring schedule's job : run as the schedule service
const service = (status) => ({ id: 3, status, user: 'Schedule Service', user_type: 'schedule', schedule_id: 9 });
const kinds = (over = {}) => ({ ended: 'off', failed: 'off', scheduled: 'off', approve: true, ...over });
const all = { profile: me, seesAll: true };
const own = { profile: me, seesAll: false };

describe('which jobs are told', () => {
  it('by default : my jobs that end (not the scheduled ones), and the approvals', () => {
    expect(shouldTell(mine('success'), 'ended', DEFAULT_KINDS, own)).toBe(true);
    expect(shouldTell(mine('failed'), 'ended', DEFAULT_KINDS, own)).toBe(true);
    expect(shouldTell(theirs('success'), 'ended', DEFAULT_KINDS, all)).toBe(false);
    expect(shouldTell(mine('success', { schedule_id: 4 }), 'ended', DEFAULT_KINDS, own)).toBe(false);
    expect(shouldTell(mine('approve'), 'approve', DEFAULT_KINDS, own)).toBe(true);
  });

  it('every choice off : nothing ends told', () => {
    for (const job of [mine('success'), mine('failed'), theirs('failed'), service('failed')])
      expect(shouldTell(job, 'ended', kinds(), all)).toBe(false);
  });

  describe('Jobs end', () => {
    it("My jobs : mine however they end, not others', not the scheduled ones", () => {
      const k = kinds({ ended: 'mine' });
      for (const s of ['success', ...NOT_SUCCESS]) expect(shouldTell(mine(s), 'ended', k, all)).toBe(true);
      expect(shouldTell(theirs('success'), 'ended', k, all)).toBe(false);
      expect(shouldTell(mine('success', { schedule_id: 4 }), 'ended', k, all)).toBe(false);
    });

    it("Anyone's jobs : every job for who sees them all, not the scheduled ones", () => {
      const k = kinds({ ended: 'all' });
      expect(shouldTell(mine('success'), 'ended', k, all)).toBe(true);
      expect(shouldTell(theirs('success'), 'ended', k, all)).toBe(true);
      expect(shouldTell(service('success'), 'ended', k, all)).toBe(false);
    });

    it("Anyone's jobs for who sees only theirs : read as My jobs", () => {
      const k = kinds({ ended: 'all' });
      expect(shouldTell(mine('success'), 'ended', k, own)).toBe(true);
      expect(shouldTell(theirs('success'), 'ended', k, own)).toBe(false);
    });
  });

  describe('Jobs fail', () => {
    it('My jobs : mine that did not succeed, scheduled ones too ; a success quiet', () => {
      const k = kinds({ failed: 'mine' });
      for (const s of NOT_SUCCESS) expect(shouldTell(mine(s), 'ended', k, all)).toBe(true);
      expect(shouldTell(mine('failed', { schedule_id: 4 }), 'ended', k, all)).toBe(true);
      expect(shouldTell(mine('success'), 'ended', k, all)).toBe(false);
      expect(shouldTell(theirs('failed'), 'ended', k, all)).toBe(false);
    });

    it("Anyone's jobs : every failure, a recurring schedule's too", () => {
      const k = kinds({ failed: 'all' });
      expect(shouldTell(theirs('aborted'), 'ended', k, all)).toBe(true);
      expect(shouldTell(service('failed'), 'ended', k, all)).toBe(true);
      expect(shouldTell(theirs('success'), 'ended', k, all)).toBe(false);
      expect(shouldTell(theirs('failed'), 'ended', k, own)).toBe(false);
    });
  });

  describe('Scheduled jobs end', () => {
    it('My schedules : the jobs I planned with Run later, however they end', () => {
      const k = kinds({ scheduled: 'mine' });
      expect(shouldTell(mine('success', { schedule_id: 4 }), 'ended', k, all)).toBe(true);
      expect(shouldTell(mine('success'), 'ended', k, all)).toBe(false);
      expect(shouldTell(service('success'), 'ended', k, all)).toBe(false);
      expect(shouldTell(theirs('success', { schedule_id: 5 }), 'ended', k, all)).toBe(false);
    });

    it("Anyone's schedules : every scheduled job, recurring schedules included", () => {
      const k = kinds({ scheduled: 'all' });
      expect(shouldTell(service('success'), 'ended', k, all)).toBe(true);
      expect(shouldTell(theirs('warning', { schedule_id: 5 }), 'ended', k, all)).toBe(true);
      expect(shouldTell(theirs('success'), 'ended', k, all)).toBe(false);
      expect(shouldTell(service('success'), 'ended', k, own)).toBe(false);
    });
  });

  it('every combination : told when any one choice takes the job in, never twice', () => {
    const jobs = [
      mine('success'),
      mine('failed'),
      mine('success', { schedule_id: 4 }),
      mine('failed', { schedule_id: 4 }),
      theirs('success'),
      theirs('failed'),
      service('success'),
      service('failed'),
    ];
    const takes = (scope, job, who) =>
      scope === 'off' ? false : scope === 'all' && who.seesAll ? true : job.user === 'ann';
    for (const ended of SCOPES)
      for (const failed of SCOPES)
        for (const scheduled of SCOPES)
          for (const who of [all, own])
            for (const job of jobs) {
              const isScheduled = !!job.schedule_id;
              const expected =
                (!isScheduled && takes(ended, job, who)) ||
                (NOT_SUCCESS.includes(job.status) && takes(failed, job, who)) ||
                (isScheduled && takes(scheduled, job, who));
              // a boolean : one notification for the job, however many choices take it in
              expect(shouldTell(job, 'ended', { ended, failed, scheduled, approve: true }, who)).toBe(expected);
            }
  });

  it('Jobs waiting for my approval off : approvals quiet, ends still told', () => {
    const k = kinds({ ended: 'mine', approve: false });
    expect(shouldTell(mine('approve'), 'approve', k, own)).toBe(false);
    expect(shouldTell(mine('success'), 'ended', k, own)).toBe(true);
  });
});

describe('whose jobs are read', () => {
  it("everyone's only when a choice is Anyone's and the user sees them all", () => {
    expect(wantsAllJobs(kinds({ ended: 'all' }), true)).toBe(true);
    expect(wantsAllJobs(kinds({ scheduled: 'all' }), true)).toBe(true);
    expect(wantsAllJobs(kinds({ ended: 'all' }), false)).toBe(false);
    expect(wantsAllJobs(kinds({ ended: 'mine', failed: 'mine' }), true)).toBe(false);
  });

  it('who sees every job : an admin, showAllJobLogs or manageAllJobs', () => {
    expect(seesAllJobs({ roles: ['admin'] })).toBe(true);
    expect(seesAllJobs({ roles: [] }, true)).toBe(true);
    expect(seesAllJobs({ roles: [], options: { showAllJobLogs: true } })).toBe(true);
    expect(seesAllJobs({ roles: [], options: { manageAllJobs: true } })).toBe(true);
    expect(seesAllJobs({ roles: ['public'], options: {} })).toBe(false);
  });
});

describe('the choices made before the scopes', () => {
  it('the old defaults : my jobs and my planned jobs', () => {
    expect(migrateKinds({ ended: true, approve: true, failedOnly: false, planned: true })).toEqual({
      ended: 'mine',
      failed: 'off',
      scheduled: 'mine',
      approve: true,
    });
  });

  it('Only failed jobs : Jobs end off, Jobs fail for my jobs', () => {
    expect(migrateKinds({ ended: true, failedOnly: true, planned: false })).toEqual({
      ended: 'off',
      failed: 'mine',
      scheduled: 'off',
      approve: true,
    });
    // nothing of mine was told : still nothing
    expect(migrateKinds({ ended: false, failedOnly: true, planned: false }).failed).toBe('off');
  });

  it('each switch off : its event off, approvals kept', () => {
    expect(migrateKinds({ ended: false, planned: false, approve: false })).toEqual({
      ended: 'off',
      failed: 'off',
      scheduled: 'off',
      approve: false,
    });
  });
});

describe('the choice kept in this browser', () => {
  beforeEach(() => localStorage.clear());

  it('nothing kept yet : the defaults', () => {
    expect(notificationKinds()).toEqual(DEFAULT_KINDS);
  });

  it('kept and read back ; a choice never kept or not one of its own takes its default', () => {
    saveNotificationKinds({ ended: 'all', failed: 'nope' });
    expect(notificationKinds()).toEqual({ ended: 'all', failed: 'off', scheduled: 'off', approve: true });
  });

  it('kept as switches before 7.12.0 : read as the same scopes', () => {
    localStorage.setItem(
      'af_job_notifications_kinds',
      JSON.stringify({ ended: true, failedOnly: true, planned: true }),
    );
    expect(notificationKinds()).toEqual({ ended: 'off', failed: 'mine', scheduled: 'off', approve: true });
  });

  it('a damaged value : the defaults', () => {
    localStorage.setItem('af_job_notifications_kinds', '{not json');
    expect(notificationKinds()).toEqual(DEFAULT_KINDS);
  });
});
