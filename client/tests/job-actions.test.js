// A job's buttons (Relaunch, Pause, Resume, Abort, Delete, the review of an approval) came only
// with the job's page : on a reload of /jobs/42 the start-up screen drew the job's facts, but its
// title line stayed grey and the buttons popped in once the app had started. They are now one
// component (AppJobActions) both draw, by the same rules (lib/jobActions.js) from the job and the
// token's user, inert on the start-up screen. The components are read as text (none is mounted in
// these tests), as the other page tests do ; the rules are run.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  isAdminUser,
  mayDeleteJobs,
  managesAllJobs,
  canManageJob,
  canDeleteJob,
  canRelaunchJob,
  canResumeJob,
  jobUnderWay,
  canAbortJob,
} from '@/lib/jobActions';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
const jobs = read('src/pages/jobs.vue');
const form = read('src/pages/form.vue');
const actions = read('src/components/AppJobActions.vue');
const loading = read('src/components/AppLoadingScreen.vue');
const skeletonPage = read('src/components/AppPageSkeleton.vue');

// ------------------------------------------------------------------
// the users and jobs the rules are run with
// ------------------------------------------------------------------
const me = { username: 'ann', type: 'local', roles: ['public'], options: { allowJobRelaunch: true } };
const admin = { username: 'root', type: 'local', roles: ['admin'], options: { allowJobRelaunch: true } };
const mine = (extra = {}) => ({ id: 7, user: 'ann', user_type: 'local', status: 'success', ...extra });
const theirs = (extra = {}) => ({ ...mine(extra), user: 'bob' });

// ------------------------------------------------------------------
// the rules (lib/jobActions.js)
// ------------------------------------------------------------------
describe("a job's buttons' rules", () => {
  it('an admin by the store, or by the role of the token, before the store knows', () => {
    expect(isAdminUser(me, false)).toBe(false);
    expect(isAdminUser(me, true)).toBe(true);
    expect(isAdminUser(admin, false)).toBe(true);
    expect(isAdminUser(null)).toBe(false);
  });

  it('deleting jobs is on unless a role turns it off', () => {
    expect(mayDeleteJobs(me)).toBe(true);
    expect(mayDeleteJobs({ options: { allowJobDeletion: false } })).toBe(false);
  });

  it('acts on its own jobs, every job when it manages them all', () => {
    expect(canManageJob(mine(), me)).toBe(true);
    expect(canManageJob(theirs(), me)).toBe(false);
    expect(canManageJob(mine({ user_type: 'ldap' }), me)).toBe(false);
    expect(canManageJob(theirs(), admin)).toBe(true);
    expect(canManageJob(theirs(), { ...me, options: { manageAllJobs: true } })).toBe(true);
    expect(managesAllJobs(me)).toBe(false);
  });

  it('deletes neither a job waiting for approval nor, without managing every job, a running one', () => {
    expect(canDeleteJob(mine(), me)).toBe(true);
    expect(canDeleteJob(mine({ status: 'approve' }), me)).toBe(false);
    expect(canDeleteJob(mine({ status: 'running' }), me)).toBe(false);
    expect(canDeleteJob(mine({ status: 'failed', abort_requested: 1 }), me)).toBe(false);
    expect(canDeleteJob(theirs({ status: 'running' }), admin)).toBe(true);
    expect(canDeleteJob(mine(), { ...me, options: { allowJobDeletion: false } })).toBe(false);
  });

  it('relaunches an ended job with allowJobRelaunch, never a build', () => {
    expect(canRelaunchJob(mine(), me)).toBe(true);
    for (const status of ['running', 'approve', 'paused']) expect(canRelaunchJob(mine({ status }), me)).toBe(false);
    expect(canRelaunchJob(mine({ job_type: 'build' }), me)).toBe(false);
    expect(canRelaunchJob(mine(), { ...me, options: {} })).toBe(false);
    expect(canRelaunchJob(theirs(), me)).toBe(false);
  });

  it('resumes a paused job that can go on, aborts a running or paused one not asked to abort', () => {
    expect(canResumeJob(mine({ status: 'paused' }), me)).toBe(true);
    expect(canResumeJob(mine({ status: 'paused', resume_refused: 'gone' }), me)).toBe(false);
    expect(canAbortJob(mine({ status: 'running' }), me)).toBe(true);
    expect(canAbortJob(mine({ status: 'paused' }), me)).toBe(true);
    expect(canAbortJob(mine({ status: 'running', abort_requested: 1 }), me)).toBe(false);
    expect(canAbortJob(mine(), me)).toBe(false);
  });

  it('aborts a workflow waiting for an approval, as the server does, by who may act on it only', () => {
    const waiting = { status: 'approve', job_type: 'workflow' };
    expect(canAbortJob(mine(waiting), me)).toBe(true);
    expect(canAbortJob(mine({ ...waiting, abort_requested: 1 }), me)).toBe(false);
    // an approver sees the job, but does not abort another user's
    expect(canAbortJob(theirs({ ...waiting, approver: true }), me)).toBe(false);
    expect(canAbortJob(theirs(waiting), admin)).toBe(true);
    // any other job waiting for its approval has not started
    expect(canAbortJob(mine({ status: 'approve', job_type: 'ansible' }), me)).toBe(false);
    expect(jobUnderWay(null)).toBe(false);
  });

  it('offers no Abort for a job the server marks abortable: false, by its form', () => {
    for (const status of ['running', 'paused']) {
      expect(canAbortJob(mine({ status, abortable: false }), me)).toBe(false);
      // the paused one can still be resumed
      expect(canResumeJob(mine({ status, abortable: false }), me)).toBe(status === 'paused');
    }
    // the ticked paused jobs : Abort selected counts and aborts only those it may
    expect(jobs).toMatch(/const selectedAbortable = computed\(\(\) => selectedPaused\.value\.filter\(canAbort\)\);/);
    expect(jobs).toMatch(/action === 'abort' \? selectedAbortable\.value : selectedPaused\.value/);
    expect(jobs).toMatch(/v-if="selectedAbortable\.length"\s+icon="ban"/);
  });

  it("the row's menu, the bar under the output and the form's page follow the same rule", () => {
    expect(jobs).toMatch(/return canAbortJob\(j, store\?\.profile, store\.isAdmin\);/);
    expect(jobs).toMatch(/<li v-if="canAbort\(j\)">/);
    expect(jobs).toMatch(/v-if="jobUnderWay\(job\)"\s+class="af-job-run-actions"/);
    expect(jobs).toMatch(/v-if="canAbort\(job\)"\s+type="button"\s+class="btn btn-danger/);
    const waiting = form.slice(form.indexOf("status.value == 'approve'"), form.indexOf("status.value == 'abandoned'"));
    expect(waiting).toMatch(/abort: jobUnderWay\(job\.value\),/);
  });
});

// ------------------------------------------------------------------
// one component, drawn by the job's page and by the start-up screen
// ------------------------------------------------------------------
describe("a job's buttons from the first frame", () => {
  it('the component asks the shared rules, and the page its own helpers through them', () => {
    expect(actions).toMatch(/from '@\/lib\/jobActions'/);
    expect(actions).toMatch(/mayDecide\(props\.job, profile\.value\)/);
    expect(jobs).toMatch(/return canManageJob\(j, store\?\.profile, store\.isAdmin\);/);
    expect(jobs).toMatch(/return canDeleteJob\(j, store\?\.profile, store\.isAdmin\);/);
  });

  it('the page draws it on its title line, with its own handlers', () => {
    const tag = jobs.slice(jobs.indexOf('<AppJobActions'), jobs.indexOf('/>', jobs.indexOf('<AppJobActions')));
    // a build has no relaunch choices : ready at once ; another job once its choices are read
    expect(tag).toMatch(/:relaunchReady="job\.job_type === 'build' \|\| relaunchOptionsFor === String\(job\.id\)"/);
    expect(tag).toMatch(/@relaunch="askRelaunch"/);
    expect(tag).toMatch(/@pause="pauseJob"/);
    expect(tag).toMatch(/@resume="resumeJob"/);
    expect(tag).toMatch(/showAbort = true;/);
    expect(tag).toMatch(/showDelete = true;/);
    expect(tag).toMatch(/@review="openReview"/);
    expect(tag).not.toMatch(/inert/);
    // the title line's buttons are no longer written out on the page
    expect(jobs).not.toMatch(/@click="askRelaunch\('all'\)"/);
  });

  it('the start-up screen draws it with the job read, inert, in the title line', () => {
    expect(loading).toMatch(/<template v-if="job" #headerActions>/);
    expect(loading).toMatch(
      /<AppJobActions :job="job" :relaunchReady="relaunchReady" :relaunchMenu="relaunchMenu" inert \/>/,
    );
    expect(loading).toMatch(/<BsSearch inert /);
    // Relaunch from the read's own choices, as the page does
    expect(loading).toMatch(/'relaunchOptions' in job\.value/);
    expect(loading).toMatch(/relaunchActions\(job\.value\?\.relaunchOptions, t\)/);
    // the skeleton takes the title line's controls instead of their placeholders
    expect(skeletonPage).toMatch(/<template v-if="look\.buttons && !\$slots\.headerActions" #actions>/);
    expect(skeletonPage).toMatch(/<slot name="headerActions"><\/slot>/);
  });

  it('inert keeps the buttons as they look, only not usable', () => {
    expect(actions).toMatch(/:inert="props\.inert \|\| undefined"/);
    // no button is disabled for it : the only disabled attribute is the one button off for a
    // reason of its own, a job whose form turns relaunch off
    expect(actions.match(/\sdisabled>|:?disabled="/g)).toHaveLength(1);
    expect(actions).toMatch(
      /<BsButton icon="redo" cssClass="text-nowrap" disabled>\{\{ t\('jobs\.relaunchJob'\) \}\}<\/BsButton>/,
    );
  });
});

describe("an execution environment's build : Relaunch job builds it again", () => {
  it('offered with allowRteBuild, ended, its image known ; not with allowJobRelaunch alone', async () => {
    const { canRelaunchJob } = await import('@/lib/jobActions');
    const build = {
      id: 7,
      status: 'success',
      job_type: 'build',
      target: 'rte-netapp',
      user: 'admin',
      user_type: 'local',
    };
    const builder = { username: 'admin', type: 'local', roles: ['admin'], options: { allowRteBuild: true } };
    const relauncher = { username: 'admin', type: 'local', roles: ['admin'], options: { allowJobRelaunch: true } };
    expect(canRelaunchJob(build, builder, true)).toBe(true);
    expect(canRelaunchJob(build, relauncher, true)).toBe(false);
    expect(canRelaunchJob({ ...build, target: '' }, builder, true)).toBe(false);
    expect(canRelaunchJob({ ...build, status: 'running' }, builder, true)).toBe(false);
  });
});
