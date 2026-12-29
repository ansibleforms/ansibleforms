'use strict';
/******************************************************************/
/*                                                                */
/*  Approval stages : an approval that runs in order through      */
/*  several stages (approval.stages), each with its own approvers */
/*  (roles, groups, users), its own quorum and its own timeout.   */
/*                                                                */
/*  How a job keeps it while it waits (jobs.approval) :           */
/*                                                                */
/*    one stage (no stages)  the approval as before, a round of   */
/*                           its own (ApprovalVote.newRound) :    */
/*                           roles, groups, users, required,      */
/*                           timeout and expires at its top       */
/*    several stages         the stages it began with (stages),   */
/*                           the one running (current : index,    */
/*                           approvers, quorum, round, expires),  */
/*                           the rounds already passed (passed),  */
/*                           and roles [] at its top : a node of  */
/*                           an older version, reading only the   */
/*                           top, lets nobody but an admin vote   */
/*                           and never times it out, so it never  */
/*                           skips a stage                        */
/*                                                                */
/*  Every reader goes through currentOf : the stage a job waits   */
/*  on, whatever its shape.                                       */
/*                                                                */
/******************************************************************/
import { randomUUID } from 'crypto';
import { memberRef, memberRefs } from './directoryTypes.js';
import { timeoutOf, onTimeoutOf, requiredOf } from '../models/approvalVote.model.js';

// what names a stage's approvers, in the order they are said
export const APPROVER_KEYS = ['roles', 'groups', 'users'];

// what a stage may say for itself ; the rest is the approval's, for every stage
const STAGE_KEYS = ['title', ...APPROVER_KEYS, 'required', 'timeout', 'onTimeout', 'notifications', 'channels'];

// ─── reading a form's approval ───────────────────────────────────────────────

/**
 * Whether an approval runs through stages : a list of at least one stage.
 *
 * Args:
 *   approval (object|null): the approval (a form's, a step's, or as a job keeps it).
 *
 * Returns:
 *   boolean: true when it has stages.
 */
export function hasStages(approval) {
  return Array.isArray(approval?.stages) && approval.stages.length > 0;
}

/**
 * A list of approvers as it is matched : strings only, entraid/<name> read as azuread/<name>
 * (lib/directoryTypes.js memberRef), as a role's members are.
 *
 * Args:
 *   list (any): the list as written.
 *
 * Returns:
 *   string[]: the approvers ; none when it is not a list.
 */
function refsOf(list) {
  return memberRefs(Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x) : []);
}

/**
 * A stage as it runs : its approvers matched as roles match them, its quorum, its timeout.
 *
 * Args:
 *   stage (object): the stage as written.
 *   index (number): its place, from 0.
 *
 * Returns:
 *   object: { index, title, roles, groups, users, required, timeout, onTimeout } and its own
 *     notifications and channels when it gives them.
 */
function stageOf(stage, index) {
  const out = {
    index,
    title: typeof stage?.title === 'string' && stage.title.trim() ? stage.title : `Stage ${index + 1}`,
    roles: Array.isArray(stage?.roles) ? stage.roles.filter((x) => typeof x === 'string' && x) : [],
    groups: refsOf(stage?.groups),
    users: refsOf(stage?.users),
    required: requiredOf(stage),
    timeout: timeoutOf(stage),
    onTimeout: onTimeoutOf(stage),
  };
  if (Array.isArray(stage?.notifications)) out.notifications = stage.notifications;
  if (Array.isArray(stage?.channels)) out.channels = stage.channels;
  return out;
}

/**
 * Adds a round to an approval point : a uuid, when it was asked, and when it expires when it has
 * a timeout (as ApprovalVote.newRound does for an approval of one stage).
 *
 * Args:
 *   point (object): the stage.
 *   now (Date): when it starts.
 *
 * Returns:
 *   object: a copy with round, asked and expires (for a timeout only).
 */
function withRound(point, now) {
  const out = { ...point, round: randomUUID(), asked: now.toISOString() };
  delete out.expires;
  if (point.timeout) out.expires = new Date(now.getTime() + point.timeout * 1000).toISOString();
  return out;
}

/**
 * The approval a job keeps as it begins to wait : for one stage, the approval with a round of its
 * own (its groups and users matched as roles match them) ; for several, the stages it begins with
 * and the first of them running.
 *
 * Args:
 *   approval (object): the approval (a form's, a step's, a workflow node's).
 *   newRound (function): (approval, now) => the approval with a round (ApprovalVote.newRound).
 *   now (Date): when it begins to wait.
 *
 * Returns:
 *   object: the approval as the job keeps it.
 */
export function startApproval(approval, newRound, now = new Date()) {
  if (!hasStages(approval)) {
    const one = { ...(approval || {}) };
    if (one.groups !== undefined) one.groups = refsOf(one.groups);
    if (one.users !== undefined) one.users = refsOf(one.users);
    return newRound(one, now);
  }
  const stages = approval.stages.map(stageOf);
  const kept = {};
  for (const [k, v] of Object.entries(approval)) if (!['stages', ...APPROVER_KEYS, 'required', 'timeout', 'onTimeout'].includes(k)) kept[k] = v;
  return { ...kept, roles: [], stages, current: withRound(stages[0], now), passed: [] };
}

/**
 * The stage a job waits on, whatever the shape it keeps its approval in.
 *
 * Args:
 *   stored (object|null): the approval as the job keeps it.
 *
 * Returns:
 *   object|null: { index, count, staged, title, roles, groups, users, required, timeout,
 *     onTimeout, round, expires } ; null for no approval.
 */
export function currentOf(stored) {
  if (!stored || typeof stored !== 'object') return null;
  if (stored.current && Array.isArray(stored.stages)) {
    return { ...stored.current, count: stored.stages.length, staged: true };
  }
  return {
    index: 0,
    count: 1,
    staged: false,
    title: stored.title,
    roles: Array.isArray(stored.roles) ? stored.roles : [],
    groups: refsOf(stored.groups),
    users: refsOf(stored.users),
    required: requiredOf(stored),
    timeout: timeoutOf(stored),
    onTimeout: onTimeoutOf(stored),
    round: String(stored.round || ''),
    expires: stored.expires,
  };
}

/**
 * The stage a job waits on with the approval time limit of the settings (APPROVAL_MAX_HOURS) on it,
 * when it has no timeout of its own : rejected that many hours after it was asked. Computed when it
 * is read, never stored, so a change of the setting holds for the jobs already waiting.
 *
 * Args:
 *   stored (object|null): the approval as the job keeps it.
 *   hours (number): the limit, 0 for none.
 *
 * Returns:
 *   object|null: the stage (currentOf), for a limit that applies with its timeout (in seconds),
 *     onTimeout (reject), expires (an ISO time) and limitHours ; null for no approval.
 */
export function limitedStage(stored, hours) {
  const stage = currentOf(stored);
  if (!stage || stage.expires || stage.timeout || !(hours > 0)) return stage;
  const asked = Date.parse(stage.staged ? stage.asked : stored.asked);
  if (!Number.isFinite(asked)) return stage;
  const seconds = hours * 3600;
  return { ...stage, timeout: seconds, onTimeout: 'reject', expires: new Date(asked + seconds * 1000).toISOString(), limitHours: hours };
}

/**
 * The approval after its current stage passed : the next stage running with a round of its own,
 * the stage that passed remembered (its round, how it passed). None after the last stage.
 *
 * Args:
 *   stored (object): the approval as the job keeps it.
 *   how (string): approved, or timeout (approved by its timeout).
 *   now (Date): when the next stage starts.
 *
 * Returns:
 *   object|null: the approval with its next stage running ; null when the stage was the last.
 */
export function nextStage(stored, how = 'approved', now = new Date()) {
  const view = currentOf(stored);
  if (!view?.staged || view.index + 1 >= view.count) return null;
  const passed = [...(Array.isArray(stored.passed) ? stored.passed : []), { index: view.index, round: view.round, how, at: now.toISOString() }];
  const next = { ...stored, current: withRound(stored.stages[view.index + 1], now), passed };
  delete next.timedOut;
  return next;
}

/**
 * The rounds of the stages a job's approval already passed : who approved one of them is not an
 * approver of a later one (four eyes across the stages), unless the approval allows it.
 *
 * Args:
 *   stored (object|null): the approval as the job keeps it.
 *
 * Returns:
 *   string[]: the rounds ; none for one stage, or before the second.
 */
export function passedRounds(stored) {
  return Array.isArray(stored?.passed) ? stored.passed.map((p) => String(p.round || '')).filter(Boolean) : [];
}

// ─── who may vote ────────────────────────────────────────────────────────────

/**
 * Whether a user is an approver of a stage : one of its roles, in one of its groups, or one of
 * its users (type/username), matched as a role matches its members. An admin always is.
 *
 * Args:
 *   user (object): the user (roles, groups, type, username).
 *   view (object|null): the stage (currentOf).
 *
 * Returns:
 *   boolean: true when the user may vote in it.
 */
export function mayApprove(user, view) {
  if (!user) return false;
  if (user.roles?.includes('admin')) return true;
  return isNamedApprover(user, view);
}

/**
 * Whether a stage names a user among its approvers : one of their roles, one of their groups, or
 * themselves. No admin's right to every approval : what a delegate may do for someone they stand
 * in for (models/approvalDelegation.model.js), never more than the stage names.
 *
 * Args:
 *   user (object): the user (roles, groups, type, username).
 *   view (object|null): the stage (currentOf).
 *
 * Returns:
 *   boolean: true when the stage names them.
 */
export function isNamedApprover(user, view) {
  if (!user || !view) return false;
  if ((view.roles || []).some((r) => user.roles?.includes(r))) return true;
  const groups = refsOf(user.groups);
  if ((view.groups || []).some((g) => groups.includes(g))) return true;
  const me = memberRef(`${user.type || 'local'}/${user.username}`);
  return (view.users || []).includes(me);
}

/**
 * The SQL condition that a job waits on a stage the user is an approver of : one of their roles,
 * groups or themselves among its approvers, at the top of its approval (one stage) or in its
 * current stage (several).
 *
 * Args:
 *   user (object): the caller (roles, groups, type, username).
 *   alias (string): the jobs table's alias with its dot ('j.'), or '' for none.
 *   delegators (object[]): the users the caller stands in for today, each as the caller (roles,
 *     groups, type, username) : their approvals are the caller's too.
 *
 * Returns:
 *   {sql: string, params: string[]}: the condition and its values ; never true for a user who
 *     is none of them.
 */
export function approverSql(user, alias = '', delegators = []) {
  const everyone = [user, ...(delegators || [])].filter(Boolean);
  const roles = [...new Set(everyone.flatMap((u) => u.roles || []).filter((r) => typeof r === 'string' && r))];
  const groups = [...new Set(everyone.flatMap((u) => refsOf(u.groups)))];
  const me = [...new Set(everyone.filter((u) => u.username).map((u) => memberRef(`${u.type || 'local'}/${u.username}`)))];
  const parts = [];
  const params = [];
  const add = (list, key) => {
    for (const value of list) {
      for (const at of [`$.${key}`, `$.current.${key}`]) {
        parts.push(`JSON_CONTAINS(${alias}approval, JSON_QUOTE(?), '${at}')`);
        params.push(value);
      }
    }
  };
  add(roles, 'roles');
  add(groups, 'groups');
  add(me, 'users');
  if (!parts.length) return { sql: '0', params: [] };
  return { sql: `(${alias}status='approve' AND JSON_VALID(${alias}approval) AND (${parts.join(' OR ')}))`, params };
}

// ─── what is said ────────────────────────────────────────────────────────────

/**
 * The approvers of a stage as the job's output says them : its roles, groups and users.
 *
 * Args:
 *   view (object): the stage (currentOf).
 *
 * Returns:
 *   string: e.g. "team-leads, ldap/DBA Team, ldap/maria".
 */
export function approversLabel(view) {
  return [...(view?.roles || []), ...(view?.groups || []), ...(view?.users || [])].join(', ');
}

/**
 * Where a stage is among its approval's stages, as the output and the votes say it.
 *
 * Args:
 *   view (object): the stage (currentOf).
 *
 * Returns:
 *   string: e.g. "stage 2 of 2, DBAs" ; '' for an approval of one stage.
 */
export function stagePlace(view) {
  return view?.staged ? `stage ${view.index + 1} of ${view.count}, ${view.title}` : '';
}

/**
 * The output line of a stage that starts.
 *
 * Args:
 *   view (object): the stage (currentOf).
 *
 * Returns:
 *   string: e.g. "Approval stage 2 of 2 (DBAs) started: ldap/DBA Team, ldap/maria (2 needed)".
 */
export function stageLine(view) {
  const needed = view.required > 1 ? ` (${view.required} needed)` : '';
  return `Approval stage ${view.index + 1} of ${view.count} (${view.title}) started: ${approversLabel(view) || 'admins only'}${needed}`;
}

/**
 * The approval as its notification sends it for the stage running : the stage named in its title,
 * the stage's own notifications and channels when it gives them.
 *
 * Args:
 *   stored (object): the approval as the job keeps it.
 *
 * Returns:
 *   object: the approval to notify (title, message, notifications, channels).
 */
export function stageNotice(stored) {
  const view = currentOf(stored);
  if (!view?.staged) return stored;
  const place = `${view.title} (stage ${view.index + 1} of ${view.count})`;
  return {
    ...stored,
    title: stored.title ? `${stored.title}: ${place}` : place,
    notifications: view.notifications ?? stored.notifications,
    channels: view.channels ?? stored.channels,
  };
}

/**
 * The title a vote is kept with (approval_votes.title) : the approval's, and the stage's for an
 * approval of several, so the trail says which stage a vote was in after the job is gone.
 *
 * Args:
 *   stored (object|null): the approval as the job keeps it.
 *
 * Returns:
 *   string|null: the title, null when there is none.
 */
export function voteTitle(stored) {
  const view = currentOf(stored);
  if (!view?.staged) return stored?.title ? String(stored.title) : null;
  const place = `${view.title} (stage ${view.index + 1} of ${view.count})`;
  return stored.title ? `${stored.title}: ${place}` : place;
}

// ─── checks of a form's approval ─────────────────────────────────────────────

/**
 * What is wrong with an approval as a form writes it, beyond its schema : stages beside approvers
 * at its top, a stage without approvers, an approval or a stage of users only that needs more of
 * them than it names (it could never pass).
 *
 * Args:
 *   approval (object|null): the approval as written.
 *   where (string): what holds it, for the message (e.g. "Form 'Deploy'").
 *
 * Returns:
 *   string[]: the problems, one sentence each ; none when it is right.
 */
export function approvalProblems(approval, where) {
  if (!approval || typeof approval !== 'object') return [];
  const problems = [];
  const named = (a) => APPROVER_KEYS.some((k) => Array.isArray(a?.[k]) && a[k].length);
  const usersOnly = (a, label) => {
    const users = Array.isArray(a?.users) ? new Set(a.users).size : 0;
    const others = ['roles', 'groups'].some((k) => Array.isArray(a?.[k]) && a[k].length);
    if (!others && users && requiredOf(a) > users) problems.push(`${label} needs ${requiredOf(a)} approvers but names only ${users} user(s): it could never pass.`);
  };
  if (hasStages(approval)) {
    if (named(approval)) problems.push(`${where}: an approval with stages names its approvers in each stage, not at its top.`);
    approval.stages.forEach((s, i) => {
      const label = `${where}, approval stage ${i + 1}`;
      if (!named(s)) problems.push(`${label} names no approvers: give it roles, groups or users.`);
      usersOnly(s, label);
    });
  } else {
    // one stage naming none (roles: []) stays as before : only an admin approves it
    usersOnly(approval, `${where}, its approval`);
  }
  return problems;
}

// what a stage may say, for the schema's tests (tests/approval-stages.test.mjs)
export { STAGE_KEYS };
