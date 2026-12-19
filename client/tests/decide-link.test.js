// A notification's Approve or Reject link on the job's page (lib/decideLink.js) : the review
// opened with its choice, or one line saying why not ; the server's word on who may decide
// (job.decisions, server Job.decisionsFor) over the roles the list goes by.
import { describe, test, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { decideFrom, withoutDecide, currentRound, decideOutcome } from '@/lib/decideLink';
import { mayDecide, mayApprove } from '@/lib/jobNotifications';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '..', file), 'utf8');

const bob = { username: 'bob', type: 'local', roles: ['public'] };
const waiting = (extra = {}) => ({
  id: 42,
  status: 'approve',
  user: 'ann',
  user_type: 'local',
  approval: { round: 'r1', roles: ['ops'] },
  ...extra,
});

describe('reading the link', () => {
  test('the choice and the round ; nothing for anything else', () => {
    expect(decideFrom({ decide: 'approve', round: 'r1' })).toEqual({ decision: 'approve', round: 'r1' });
    expect(decideFrom({ decide: 'reject' })).toEqual({ decision: 'reject', round: '' });
    expect(decideFrom({ decide: 'delete' })).toBeNull();
    expect(decideFrom({})).toBeNull();
  });

  test('the address keeps the rest of its query', () => {
    expect(withoutDecide({ decide: 'approve', round: 'r1', tab: 'output' })).toEqual({ tab: 'output' });
  });

  test("the round : the stage running's, else the approval's, from an object or the list's string", () => {
    expect(currentRound(waiting())).toBe('r1');
    expect(currentRound({ approval: JSON.stringify({ stages: [{}, {}], current: { round: 'r2' } }) })).toBe('r2');
    expect(currentRound({ approval: '{broken' })).toBe('');
  });
});

describe('what it opens', () => {
  const wanted = { decision: 'approve', round: 'r1' };
  test('the review, while the stage still waits on this user', () => {
    expect(decideOutcome(waiting({ decisions: { approve: true, reject: true } }), wanted, bob)).toBe('open');
  });
  test('decided : no longer waiting, or the stage it asked for is over', () => {
    expect(decideOutcome(waiting({ status: 'success' }), wanted, bob)).toBe('decided');
    expect(
      decideOutcome(waiting({ decisions: { approve: true, reject: true } }), { decision: 'approve', round: 'r0' }, bob),
    ).toBe('decided');
  });
  test('not an approver : the server says so', () => {
    expect(decideOutcome(waiting({ decisions: { approve: false, reject: false } }), wanted, bob)).toBe('notApprover');
  });
  test('its own job : Approve opens too, the dialog offers Reject only', () => {
    expect(decideOutcome(waiting({ decisions: { approve: false, reject: true } }), wanted, bob)).toBe('open');
  });
});

describe("the server's word on who may decide", () => {
  test("a stage's group, user or delegation the roles do not show : decisions win", () => {
    const job = waiting({ decisions: { approve: true, reject: true } });
    expect(mayDecide(job, bob)).toBe(true);
    expect(mayApprove(job, bob)).toBe(true);
    expect(mayApprove(waiting({ decisions: { approve: false, reject: true } }), bob)).toBe(false);
  });
  test('the list, without them, by the roles as before', () => {
    expect(mayDecide(waiting(), bob)).toBe(false);
    expect(mayDecide(waiting(), { ...bob, roles: ['ops'] })).toBe(true);
  });
});

describe('the jobs page', () => {
  const page = read('src/pages/jobs.vue');
  test('reads the link once, drops it from the address, opens the review with that choice', () => {
    expect(page).toMatch(/router\.replace\(\{ path: route\.path, query: withoutDecide\(route\.query\) \}\)/);
    expect(page).toMatch(/openReview\(route\.params\.id, wanted\)/);
    expect(page).toMatch(/:cssClass="reviewPreferred === 'approve' \? 'active' : ''"/);
    expect(page).toMatch(/:cssClass="reviewPreferred === 'reject' \? 'active' : ''"/);
  });
});
