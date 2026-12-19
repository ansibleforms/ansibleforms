/******************************************************************/
/*                                                                */
/*  Desktop notifications of jobs : one when a job ends (its own, */
/*  or anyone's for who sees every job), one when it fails, one   */
/*  when a scheduled job ends, one when a job waits for its       */
/*  approval. Turned on per browser in Profile > Notifications,   */
/*  after the browser's own permission, with whose jobs each      */
/*  event is told for.                                            */
/*                                                                */
/*  It hears the jobs change on the live stream the header        */
/*  already follows (lib/liveEvents.js) and compares the user's   */
/*  jobs with what it saw before : nothing is polled, nothing is  */
/*  stored on the server. It works while an AnsibleForms tab is   */
/*  open, even in the background ; with every tab closed nothing  */
/*  is sent.                                                      */
/*                                                                */
/*  Every open tab hears the same change : a notification carries */
/*  a tag per job and status, so the browser shows it once. A job */
/*  waiting for an approval gets Approve and Reject buttons,      */
/*  through public/notifications-sw.js.                           */
/*                                                                */
/******************************************************************/
import axios from 'axios';
import { listen } from '@/lib/liveEvents';
import { durationSeconds, formatDuration } from '@/lib/jobTime';
import { toast } from 'vue-sonner';
import Helpers from '@/lib/Helpers';
import BaseUrl from '@/lib/BaseUrl';
import State from '@/lib/State';
import { seesAllJobs } from '@/lib/jobActions';

// ─── the browser's choice ────────────────────────────────────────────────────

// on or off for this browser (Profile > Notifications ; Profile > Preferences before 7.12.0, the
// same key, so the choice made there stays)
const STORAGE_KEY = 'af_job_notifications';
// which kinds of notification, in this browser (Profile > Notifications), as a JSON object ; none
// kept yet : the defaults, which tell what was told before the kinds existed
const KINDS_KEY = 'af_job_notifications_kinds';

/**
 * The kinds of notification and their defaults : five events, each told for whose jobs (a
 * scope : 'off', 'mine' or 'all').
 *   ended      a job ends, however it ended ; the jobs a schedule launched have their own choice
 *   failed     a job ends without succeeding (NOT_SUCCESS), scheduled ones too
 *   started    a schedule launches a job (jobs.schedule_id), seen first while it runs : the
 *              same scopes as scheduled ; told once, apart from its end
 *   scheduled  a job a schedule launched ends (jobs.schedule_id) : 'mine' the ones planned by
 *              the user with Run later (they run under its name), 'all' every one, recurring
 *              schedules included (they run as the schedule service)
 *   approve    a job stops for an approval : 'mine' the ones the user may give (its current
 *              stage's approver), 'all' every one, whoever may give it
 * 'all' is for who sees every user's jobs (jobActions seesAllJobs) ; for anybody else it reads as
 * 'mine'.
 */
export const DEFAULT_KINDS = Object.freeze({
  ended: 'mine',
  failed: 'off',
  started: 'off',
  scheduled: 'off',
  approve: 'mine',
});

// whose jobs an event is told for : none, the user's own, everyone's
export const SCOPES = Object.freeze(['off', 'mine', 'all']);
// the events told for whose jobs, in the view's order
export const SCOPED_KINDS = Object.freeze(['ended', 'failed', 'started', 'scheduled', 'approve']);
// the events told from the jobs looked at (wantsAllJobs) : a job that starts or ends
const LISTED_KINDS = Object.freeze(['ended', 'failed', 'started', 'scheduled']);

// the statuses of a job that did not succeed : every end but success (Jobs fail)
export const NOT_SUCCESS = ['warning', 'failed', 'aborted', 'rejected', 'abandoned'];

// the statuses a job ends with : the jobs menu's Past
export const FINAL_STATUSES = ['success', 'warning', 'failed', 'aborted', 'rejected', 'abandoned'];

// how many of the user's newest jobs are compared : a job ending is one of its latest
const MINE_SHOWN = 25;
// how many of everyone's newest jobs are compared, when anyone's jobs are told : more of them
// start and end in the same while
const ALL_SHOWN = 50;
// how many of the newest jobs are searched for the ones waiting for its approval
const APPROVALS_SHOWN = 50;

/**
 * Whether this browser can show notifications here : the API is there and the page is secure
 * (browsers refuse notifications to a page served over plain http).
 *
 * Returns:
 *   boolean: true when it can.
 */
export function notificationsSupported() {
  return typeof window !== 'undefined' && 'Notification' in window && !!window.isSecureContext;
}

/**
 * What the browser allows this site : 'granted', 'denied' or 'default' (not asked yet), or
 * 'unsupported' when it cannot show notifications here.
 *
 * Returns:
 *   string: the permission.
 */
export function notificationPermission() {
  return notificationsSupported() ? window.Notification.permission : 'unsupported';
}

/**
 * Whether the user turned the notifications on in this browser.
 *
 * Returns:
 *   boolean: true when turned on (the browser's permission aside).
 */
export function notificationsChosen() {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Remembers the choice in this browser.
 *
 * Args:
 *   on (boolean): true to turn them on.
 */
function saveChoice(on) {
  try {
    if (on) localStorage.setItem(STORAGE_KEY, '1');
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // storage refused (a private window) : the choice lasts as long as the page
  }
}

/**
 * The kinds chosen before 7.12.0's scopes, as the scopes that tell the same jobs : Jobs I launched
 * end and My scheduled jobs (booleans) become My jobs and My schedules ; with Only failed jobs,
 * both become Jobs fail for my jobs (it covers the scheduled ones too) ; Jobs waiting for my
 * approval becomes Mine to approve.
 *
 * Args:
 *   old (object): { ended, approve, failedOnly, planned }, booleans, some missing.
 *
 * Returns:
 *   object: { ended, failed, started, scheduled, approve }.
 */
export function migrateKinds(old) {
  const ended = old?.ended !== false;
  const planned = old?.planned !== false;
  const approve = old?.approve === false ? 'off' : 'mine';
  if (old?.failedOnly === true)
    return { ended: 'off', failed: ended || planned ? 'mine' : 'off', started: 'off', scheduled: 'off', approve };
  return {
    ended: ended ? 'mine' : 'off',
    failed: 'off',
    started: 'off',
    scheduled: planned ? 'mine' : 'off',
    approve,
  };
}

/**
 * The kinds of notification chosen in this browser : the defaults for those never chosen (an
 * older browser, a new kind), the choices made before the scopes turned into them (migrateKinds).
 *
 * Returns:
 *   object: { ended, failed, started, scheduled, approve }, each a scope of SCOPES.
 */
export function notificationKinds() {
  let kept;
  try {
    kept = JSON.parse(localStorage.getItem(KINDS_KEY) || '{}') || {};
  } catch {
    kept = {};
  }
  if (typeof kept !== 'object') kept = {};
  // kept as booleans before the scopes : read as the scopes that tell the same
  if (typeof kept.ended === 'boolean' || 'failedOnly' in kept || 'planned' in kept) kept = migrateKinds(kept);
  // the approvals alone kept as a switch (their scope came after the others') : on, the user's own
  if (typeof kept.approve === 'boolean') kept = { ...kept, approve: kept.approve ? 'mine' : 'off' };
  const kinds = { ...DEFAULT_KINDS };
  for (const key of SCOPED_KINDS) if (SCOPES.includes(kept[key])) kinds[key] = kept[key];
  return kinds;
}

/**
 * Keeps the kinds of notification in this browser.
 *
 * Args:
 *   kinds (object): { ended, failed, started, scheduled, approve } ; the others are left out, a value
 *     that is none of its own takes its default.
 */
export function saveNotificationKinds(kinds) {
  const kept = {};
  for (const key of SCOPED_KINDS) kept[key] = SCOPES.includes(kinds?.[key]) ? kinds[key] : DEFAULT_KINDS[key];
  try {
    localStorage.setItem(KINDS_KEY, JSON.stringify(kept));
  } catch {
    // storage refused (a private window) : the choice lasts as long as the page
  }
}

/**
 * Whether a scope takes in a job : 'all' every job (for who sees them all, else as 'mine'),
 * 'mine' the user's own, 'off' none.
 *
 * Args:
 *   scope (string): one of SCOPES.
 *   job (object): the job, { user, user_type }.
 *   who (object): { profile (the signed-in user), seesAll (it sees every user's jobs) }.
 *
 * Returns:
 *   boolean: true when the job is in it.
 */
function inScope(scope, job, { profile, seesAll } = {}) {
  if (scope === 'all' && seesAll) return true;
  if (scope === 'all' || scope === 'mine') return isOwnJob(job, profile);
  return false;
}

/**
 * Whether anyone's jobs are looked at : an event told for all of them, for who sees them all.
 *
 * Args:
 *   kinds (object): the kinds chosen (notificationKinds).
 *   seesAll (boolean): the user sees every user's jobs.
 *
 * Returns:
 *   boolean: true when everyone's jobs are read, not only the user's.
 */
export function wantsAllJobs(kinds, seesAll) {
  return !!seesAll && LISTED_KINDS.some((key) => kinds?.[key] === 'all');
}

/**
 * Whether a job that ended or waits is told, by the kinds chosen : an ended job by Jobs end (a
 * job no schedule launched), by Jobs fail (it did not succeed) or by Scheduled jobs end (a
 * schedule launched it), each for whose jobs it is set to ; a job waiting for approval by Jobs
 * waiting for approval : Mine to approve when the user may give it (mayApprove), Anyone's every
 * one (for who sees them all, else as Mine to approve) ; a scheduled job that starts by
 * Scheduled jobs start. However many of them take it in, a job is told once for each event.
 *
 * Args:
 *   job (object): the job, { status, schedule_id, user, user_type }.
 *   kind (string): 'ended', 'started' or 'approve'.
 *   kinds (object): the kinds chosen (notificationKinds).
 *   who (object): { profile (the signed-in user, { username, type }), seesAll (it sees every
 *     user's jobs) }.
 *
 * Returns:
 *   boolean: true when it is told.
 */
export function shouldTell(job, kind, kinds = DEFAULT_KINDS, who = {}) {
  if (kind === 'approve') {
    if (kinds.approve === 'all' && who.seesAll) return true;
    return (kinds.approve === 'mine' || kinds.approve === 'all') && mayApprove(job, who.profile);
  }
  const scheduled = Number(job?.schedule_id) > 0;
  if (kind === 'started') return scheduled && inScope(kinds.started, job, who);
  if (kind !== 'ended') return false;
  if (!scheduled && inScope(kinds.ended, job, who)) return true;
  if (NOT_SUCCESS.includes(job?.status) && inScope(kinds.failed, job, who)) return true;
  if (scheduled && inScope(kinds.scheduled, job, who)) return true;
  return false;
}

/**
 * Whether notifications are sent : turned on, and allowed by the browser.
 *
 * Returns:
 *   boolean: true when they are.
 */
export function notificationsActive() {
  return notificationsChosen() && notificationPermission() === 'granted';
}

/**
 * Turns the notifications on : the browser asks the user first, the first time. Refused, they
 * stay off.
 *
 * Returns:
 *   Promise<string>: the browser's answer ('granted', 'denied', 'default'), or 'unsupported'.
 */
export async function turnNotificationsOn() {
  if (!notificationsSupported()) return 'unsupported';
  let answer = window.Notification.permission;
  if (answer === 'default') answer = await window.Notification.requestPermission();
  saveChoice(answer === 'granted');
  if (answer === 'granted') registration();
  return answer;
}

/**
 * Turns the notifications off in this browser (the browser's permission stays as it is).
 */
export function turnNotificationsOff() {
  saveChoice(false);
  reset();
}

// ─── what was seen ───────────────────────────────────────────────────────────
// Kept for the page's lifetime, not per component : the header that hears the changes is
// mounted again on every page, and a job that ended meanwhile must still be told.

const seen = new Map(); // job id -> its status when last seen
let primed = false; // the first look only learns : jobs that ended before say nothing
let newestAtPrime = 0; // a job newer than this one appeared since : it was launched since
let readingAll = false; // the last look read everyone's jobs, not only the user's
// the jobs a notification asked to approve, while they may still wait : once one no longer waits
// for the user's vote (decided, its stage over, aborted, deleted, timed out), its notification is
// closed. Not forgotten by reset : a notification shown stays to be closed
const askedApproval = new Set();
const plainShown = new Map(); // tag -> a plain notification shown (no worker), to close it

/**
 * Forgets what was seen : the next look learns again, telling nothing.
 */
function reset() {
  seen.clear();
  primed = false;
  newestAtPrime = 0;
  readingAll = false;
}

// ─── deciding ────────────────────────────────────────────────────────────────

/**
 * A job's approval as an object : the list sends it as a JSON string, the job's page as an
 * object.
 *
 * Args:
 *   job (object): the job.
 *
 * Returns:
 *   object|null|false: the approval ; null when the job has none ; false when it cannot be read.
 */
function approvalOf(job) {
  if (!job?.approval) return null;
  if (typeof job.approval !== 'string') return job.approval;
  try {
    return JSON.parse(job.approval);
  } catch {
    return false;
  }
}

/**
 * Whether the job is the signed-in user's own : launched by that username with that login type.
 *
 * Args:
 *   job (object): the job, { user, user_type }.
 *   profile (object): the signed-in user, { username, type }.
 *
 * Returns:
 *   boolean: true for its own job.
 */
export function isOwnJob(job, profile) {
  return !!job?.user && job.user === profile?.username && (job.user_type || 'local') === (profile?.type || 'local');
}

/**
 * Whether the user may decide on a job waiting for approval at all, Reject included, as the jobs
 * page decides it (an admin any, else one of the roles the job's approval names ; none named,
 * anyone who sees it). The requester may always reject (withdraw) their own job. Not when they
 * already voted on it.
 *
 * Args:
 *   job (object): the job, its approval a JSON string (the list) or an object.
 *   profile (object): the signed-in user, { roles }.
 *
 * Returns:
 *   boolean: true when it may.
 */
export function mayDecide(job, profile) {
  // already voted on this approval (an approval needing several approvers) : asked no more
  if (job?.voted === true) return false;
  // the job's page says it as the server judges a vote (its stage's roles, groups and users, a
  // delegation : server Job.decisionsFor) ; the list says it too (approver, server markApprover :
  // the stage's roles, groups and users, a delegation to the user, their group or their role) ;
  // a job without either, by the approval's roles
  if (job?.decisions) return job.decisions.reject === true || job.decisions.approve === true;
  if (typeof job?.approver === 'boolean') return job.approver;
  const roles = profile?.roles || [];
  if (roles.includes('admin')) return true;
  const approval = approvalOf(job);
  if (approval === null) return true;
  if (approval === false) return false;
  return (approval?.roles || []).some((role) => roles.includes(role));
}

/**
 * Whether the user may APPROVE a job : as mayDecide, and the four-eyes rule of the server
 * (server/src/models/job.model.js Job.approve) - who launched the job does not approve it
 * themselves, unless its approval allows it (allowSelf: true) or they are an admin. Offering
 * Approve there only led to the server refusing it.
 *
 * Args:
 *   job (object): the job, { approval, user, user_type }.
 *   profile (object): the signed-in user, { username, type, roles }.
 *
 * Returns:
 *   boolean: true when it may.
 */
export function mayApprove(job, profile) {
  if (!mayDecide(job, profile)) return false;
  // the server's word on the job's page, the four-eyes rule included
  if (job?.decisions) return job.decisions.approve === true;
  if ((profile?.roles || []).includes('admin')) return true;
  if (!isOwnJob(job, profile)) return true;
  return approvalOf(job)?.allowSelf === true;
}

/**
 * What is new since the last look : the jobs that ended, the scheduled jobs that started, the
 * jobs that now wait for its approval. The first look only learns.
 *
 * Args:
 *   mine (object[]): the newest jobs looked at : the user's, or everyone's (wantsAllJobs).
 *   waiting (object[]): the newest jobs that wait for an approval it may give.
 *   profile (object): the signed-in user, { username, type }.
 *
 * Returns:
 *   {ended: object[], started: object[], approve: object[]}: the jobs to tell, each once.
 */
export function whatIsNew(mine, waiting, profile) {
  const ended = [];
  const started = [];
  const approve = [];
  const isMine = (j) => j.user === profile?.username && (j.user_type || 'local') === (profile?.type || 'local');
  if (primed) {
    for (const j of mine) {
      // a multistep job's steps : its own job tells
      if (j.parent_id) continue;
      const before = seen.get(j.id);
      // a schedule's job seen for the first time, still going : it started since the last look
      if (!FINAL_STATUSES.includes(j.status)) {
        if (Number(j.schedule_id) > 0 && !before && j.id > newestAtPrime) started.push(j);
        continue;
      }
      // ended since the last look : seen going, or launched since and ended at once
      if (before ? !FINAL_STATUSES.includes(before) : j.id > newestAtPrime) ended.push(j);
    }
    for (const j of waiting) {
      // its own job waiting : it knows, it launched it
      if (j.status !== 'approve' || isMine(j)) continue;
      const before = seen.get(j.id);
      if (before ? before !== 'approve' : j.id > newestAtPrime) approve.push(j);
    }
  }
  for (const j of [...mine, ...waiting]) seen.set(j.id, j.status);
  if (!primed) newestAtPrime = Math.max(0, ...[...mine, ...waiting].map((j) => Number(j.id) || 0));
  primed = true;
  return { ended, started, approve };
}

/**
 * The jobs whose approval notification is to be closed : asked before, and no longer among those
 * that wait for the user's vote.
 *
 * Args:
 *   asked (Set<number>|number[]): the jobs a notification asked to approve.
 *   waiting (object[]): the jobs that wait for the user's vote now (status approve, theirs to
 *     give, not voted yet).
 *
 * Returns:
 *   number[]: the jobs, by id.
 */
export function withdrawnApprovals(asked, waiting) {
  const still = new Set((waiting || []).filter((j) => j?.status === 'approve').map((j) => Number(j.id)));
  return [...(asked || [])].map(Number).filter((id) => !still.has(id));
}

// ─── telling ─────────────────────────────────────────────────────────────────

/**
 * The site's icon, for the notification : the one the page shows in its tab.
 *
 * Returns:
 *   string|undefined: its address.
 */
function siteIcon() {
  return document.querySelector('link[rel~="icon"]')?.href || undefined;
}

// ─── the service worker : notifications with buttons ─────────────────────────
// Shown through public/notifications-sw.js, a notification can carry buttons (Approve, Reject)
// where the browser shows them ; a click comes back here as a message, to the one tab the
// worker picked, which holds the sign-in and acts. Without a worker (a browser that has none, a
// refused registration) the notifications are plain ones, a click opening the job.

let ctxNow = null; // the translations, router and store of the header that follows the jobs
let worker = null; // the registration, once asked for (a promise)
let hearing = false; // the worker's messages heard once per page

/**
 * The worker's registration, registered once : null when there can be none.
 *
 * Returns:
 *   Promise<ServiceWorkerRegistration|null>: the registration, active.
 */
function registration() {
  if (worker) return worker;
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return Promise.resolve(null);
  worker = navigator.serviceWorker
    .register(`${BaseUrl}/notifications-sw.js`, { scope: `${BaseUrl}/` })
    .then(() => navigator.serviceWorker.ready)
    .catch(() => null);
  return worker;
}

/**
 * Approves or rejects a job from its notification's button, as the jobs page does, and says
 * how it went : a toast for the tab, a notification for the user who is elsewhere.
 *
 * Args:
 *   decision (string): 'approve' or 'reject'.
 *   id (number): the job.
 *   form (string): its form, to name it.
 */
async function decide(decision, id, form) {
  const { t } = ctxNow;
  const name = form || t('profilePage.notificationsJob', { id });
  let message;
  let ok = false;
  try {
    const result = await axios.post(`/api/v2/job/${id}/${decision}`, {});
    ok = result.status === 200;
    message = result.data?.message || `${name}: ${t(decision === 'approve' ? 'jobs.approve' : 'jobs.reject')}`;
  } catch (err) {
    message = Helpers.parseAxiosResponseError(err) || t('jobs.alreadyDecided');
  }
  if (ok) toast.success(message);
  else toast.error(message);
  show({ title: name, body: message, tag: `af-job-${id}-decided` });
}

/**
 * Hears the worker's messages once : a click on a notification, its button or itself.
 */
function hearWorker() {
  if (hearing || typeof navigator === 'undefined' || !navigator.serviceWorker) return;
  hearing = true;
  navigator.serviceWorker.addEventListener('message', (event) => {
    const msg = event.data || {};
    if (msg.type !== 'af-job-notification' || !ctxNow) return;
    if (msg.decision === 'approve' || msg.decision === 'reject') decide(msg.decision, msg.id, msg.form);
    else if (msg.open) ctxNow.router.push(msg.open).catch(() => {});
  });
}

/**
 * Shows one notification : through the worker when there is one (with its buttons), else a
 * plain one ; a click brings the tab to the front, on the job.
 *
 * Args:
 *   n (object): { title, body, tag (one per job and status, so several tabs show it once),
 *     id, form (the job), open (its place in the app), actions (the buttons, [{ action, title }]) }.
 */
async function show({ title, body, tag, id, form, open, actions = [] }) {
  const icon = siteIcon();
  const reg = await registration();
  if (reg?.showNotification) {
    try {
      await reg.showNotification(title, {
        body,
        tag,
        icon,
        actions,
        data: { id, form, open, url: open ? `${window.location.origin}${BaseUrl}${open}` : undefined },
      });
      return;
    } catch {
      // the worker refused (no permission any more) : a plain one
    }
  }
  try {
    const n = new window.Notification(title, { body, tag, icon });
    plainShown.set(tag, n);
    n.onclose = () => plainShown.get(tag) === n && plainShown.delete(tag);
    n.onclick = () => {
      window.focus();
      if (open) ctxNow?.router.push(open).catch(() => {});
      n.close();
    };
  } catch {
    // a browser that shows notifications only from a service worker, and none here
  }
}

/**
 * Closes the notifications of a tag : the worker's (on every tab it showed them) and a plain one
 * this page showed.
 *
 * Args:
 *   tag (string): the notification's tag (af-job-<id>-approve).
 */
async function closeNotification(tag) {
  plainShown.get(tag)?.close();
  plainShown.delete(tag);
  try {
    const reg = await registration();
    const shown = reg?.getNotifications ? await reg.getNotifications({ tag }) : [];
    for (const n of shown || []) n.close();
  } catch {
    // no worker, or it is gone : nothing more to close
  }
}

// a look under way, and whether a change was heard meanwhile : looks never overlap (two at once
// compared their jobs with the same `seen` and told a job twice, or each half of it), and a
// change heard during one is looked at once more right after it, not lost
let looking = false;
let lookAgain = false;

/**
 * Looks at the user's jobs, one look at a time : a change heard while a look runs asks for one
 * more look after it (however many changes were heard, one more is enough).
 *
 * Args:
 *   ctx (object): { t, router, store } - the translations, the router, the app store.
 */
async function lookOnce(ctx) {
  if (looking) {
    lookAgain = true;
    return;
  }
  looking = true;
  try {
    do {
      lookAgain = false;
      await look(ctx);
    } while (lookAgain);
  } finally {
    looking = false;
  }
}

/**
 * Looks at the user's jobs once and tells what is new.
 *
 * Args:
 *   ctx (object): { t, router, store } - the translations, the router, the app store.
 */
async function look({ t, router, store }) {
  if (!notificationsActive()) {
    reset();
    return;
  }
  const profile = store.profile;
  if (!profile?.username) return;
  // the kinds chosen in this browser (Profile > Notifications) : the user's jobs, or everyone's
  // when an event is told for anyone's jobs (who sees them all only)
  const kinds = notificationKinds();
  const seesAll = seesAllJobs(profile, store.isAdmin);
  const all = wantsAllJobs(kinds, seesAll);
  // another list than the last look's : learnt again, so the jobs it adds tell nothing at once
  if (all !== readingAll) reset();
  readingAll = all;
  const params = all
    ? new URLSearchParams({ records: String(ALL_SHOWN) })
    : new URLSearchParams({ records: String(MINE_SHOWN), user: profile.username, user_type: profile.type || 'local' });
  let mine;
  let waiting = [];
  try {
    mine = (await axios.get(`/api/v2/job?${params}`)).data?.records || [];
    // the jobs waiting for approval : those it may give looked up only when there are some (the
    // count is the header bell's, State.refreshApprovals, read once for both on the same change) ;
    // anyone's, every time. Which are told : shouldTell
    const count = await State.refreshApprovals();
    const anyonesApprovals = kinds.approve === 'all' && seesAll;
    if (kinds.approve !== 'off' && (count > 0 || anyonesApprovals)) {
      const newest = (await axios.get(`/api/v2/job?records=${APPROVALS_SHOWN}`)).data?.records || [];
      waiting = newest.filter((j) => j.status === 'approve' && (anyonesApprovals || mayApprove(j, profile)));
    }
  } catch {
    // signed out, no right to see jobs, or the server away : the next change looks again
    return;
  }
  // the approvals asked before that no longer wait for the user's vote (waiting : theirs to give
  // and not voted, or anyone's for Anyone's) : their notifications go
  for (const id of withdrawnApprovals(askedApproval, waiting)) {
    askedApproval.delete(id);
    closeNotification(`af-job-${id}-approve`);
  }
  const found = whatIsNew(mine, waiting, profile);
  // what is told of what is new, by the kinds chosen
  const who = { profile, seesAll };
  const ended = found.ended.filter((j) => shouldTell(j, 'ended', kinds, who));
  const started = found.started.filter((j) => shouldTell(j, 'started', kinds, who));
  const approve = found.approve.filter((j) => shouldTell(j, 'approve', kinds, who));
  const current = router.currentRoute.value.path;
  const name = (j) => j.form || j.target || t('profilePage.notificationsJob', { id: j.id });
  for (const j of ended) {
    // the user looks at that job : it sees it end
    if (document.visibilityState === 'visible' && current === `/jobs/${j.id}`) continue;
    const duration = formatDuration(durationSeconds(j));
    show({
      title: `${name(j)}: ${t(`jobs.menu.${j.status}`)}`,
      // a job that needs attention : why, under the job's number
      body: [t('profilePage.notificationsBody', { id: j.id, duration }), j.status_message].filter(Boolean).join('\n'),
      tag: `af-job-${j.id}-${j.status}`,
      id: j.id,
      form: j.form,
      open: `/jobs/${j.id}`,
    });
  }
  // a scheduled job that started : its own tag, so its end later is a notification of its own
  for (const j of started) {
    if (document.visibilityState === 'visible' && current === `/jobs/${j.id}`) continue;
    show({
      title: `${name(j)}: ${t('profilePage.notificationsStarted')}`,
      body: t('profilePage.notificationsStartedBody', { id: j.id }),
      tag: `af-job-${j.id}-started`,
      id: j.id,
      form: j.form,
      open: `/jobs/${j.id}`,
    });
  }
  // a job waiting for its approval : Approve and Reject on the notification (where the browser
  // shows buttons ; Chrome and Edge show two), Open job when there is room, the notification
  // itself opening the approvals
  for (const j of approve) {
    askedApproval.add(Number(j.id));
    show({
      title: `${name(j)}: ${t('jobs.menu.approve')}`,
      body: t('profilePage.notificationsApprovalBody', { id: j.id, user: j.user }),
      tag: `af-job-${j.id}-approve`,
      id: j.id,
      form: j.form,
      open: '/jobs/approval',
      actions: [
        { action: 'approve', title: t('jobs.approve') },
        { action: 'reject', title: t('jobs.reject') },
        { action: 'open', title: t('jobs.openJob') },
      ],
    });
  }
}

/**
 * Follows the user's jobs while the caller lives (the header, on every page) : a look now,
 * then one at each change of the jobs.
 *
 * Args:
 *   ctx (object): { t, router, store } - the translations, the router, the app store.
 *
 * Returns:
 *   function: stops following.
 */
export function followJobNotifications(ctx) {
  ctxNow = ctx;
  hearWorker();
  // the worker registered as soon as the notifications are on, so the first one has it
  if (notificationsActive()) registration();
  const run = () => lookOnce(ctx);
  run();
  return listen('jobs', run);
}

export default {
  notificationsSupported,
  notificationPermission,
  notificationsChosen,
  notificationsActive,
  turnNotificationsOn,
  turnNotificationsOff,
  notificationKinds,
  saveNotificationKinds,
  shouldTell,
  withdrawnApprovals,
  migrateKinds,
  wantsAllJobs,
  followJobNotifications,
  whatIsNew,
  mayDecide,
  mayApprove,
  isOwnJob,
};
