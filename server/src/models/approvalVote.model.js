'use strict';
/******************************************************************/
/*                                                                */
/*  Approval votes : who approved or rejected a job waiting for   */
/*  approval, when, and what they said (approval_votes).          */
/*                                                                */
/*  A vote is kept by the job's id, form and approval title, not  */
/*  linked to the job : the trail outlives the job's cleanup, as  */
/*  Ascender's WorkflowApprovalVote does. Votes are never edited  */
/*  or deleted through the app.                                   */
/*                                                                */
/*  Every time a job begins to wait for approval, its approval    */
/*  gets a round of its own (newRound) : a workflow with two      */
/*  approval nodes, or a multistep with two approving steps,      */
/*  never mixes the votes of one with the other.                  */
/*                                                                */
/*  An approval may need several approvers (approval.required, a  */
/*  workflow node's required_approvals) : the distinct users who  */
/*  approved in its round are counted, as Ascender's quorum. A    */
/*  single reject ends it.                                        */
/*                                                                */
/*  An approval may time out (approval.timeout, in seconds, as    */
/*  AWX's and Ascender's) : its round then carries when it        */
/*  expires, and the approval timeouts system task approves or    */
/*  rejects it then (onTimeout), as Ascender's on_timeout. A      */
/*  timeout is no vote.                                           */
/*                                                                */
/******************************************************************/
import { randomUUID } from 'crypto';
import mysql from './db.model.js';
import Errors from '../lib/errors.js';

// ─── limits ──────────────────────────────────────────────────────────────────

// what a vote can be
export const VOTES = ['approve', 'reject'];
// the votes a page of the trail holds by default, and at most
export const PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 500;

// the columns a vote is read with
const COLUMNS = 'id, job_id, round, form, title, `user`, user_type, vote, comment, on_behalf_of, on_behalf_via, created_at';

// ─── helpers ─────────────────────────────────────────────────────────────────

/**
 * A vote's comment as it is stored : the text as typed, none when it is empty or not text.
 * There is no length limit of the app's own, as in Ascender : the request's size limit is the
 * only one.
 *
 * Args:
 *   comment (any): the comment the voter sent.
 *
 * Returns:
 *   string|null: the comment, null when there is none.
 */
export function commentOf(comment) {
  if (typeof comment !== 'string') return null;
  return comment.trim() ? comment : null;
}

/**
 * A comment on one line, for the job's output : its line breaks and runs of spaces as one space.
 *
 * Args:
 *   comment (string|null): the stored comment.
 *
 * Returns:
 *   string: the comment on one line, '' when there is none.
 */
export function oneLine(comment) {
  return comment ? comment.replace(/\s+/g, ' ').trim() : '';
}

/**
 * The output line a vote prints in the job : who voted, the stage it was in for an approval of
 * several (lib/approvalStages.js), how far the quorum is when it needs several approvers, and what
 * they said.
 *
 * Args:
 *   vote (string): approve or reject.
 *   username (string): who voted.
 *   comment (string|null): what they said.
 *   progress (object|null): { count, required, place } : the approvals so far, the approvals
 *     needed, and the stage (e.g. "stage 2 of 2, DBAs") ; none for an approval one approver
 *     decides.
 *
 *   forWhom (string|null): the user the voter voted for as their delegate (type/username) ;
 *     none for a vote of their own.
 *   via (string|null): where the vote came from when not the app (Slack) ; none from the app.
 *   through (string|null): the group or role a delegation to it reached the voter through
 *     (ldap/DBAs, dba) ; none for a delegation to them by name.
 *
 * Returns:
 *   string: e.g. "changed: [approved by alice] Looks right", "changed: [approved by bob, 1 of 2]",
 *     "changed: [approved by bob, stage 2 of 2, DBAs, 1 of 2]", "changed: [approved by john, for
 *     ldap/maria]", "changed: [approved by john (ldap/DBAs), for ldap/maria]", "changed:
 *     [approved by maria, in Slack]".
 */
export function voteLine(vote, username, comment, progress = null, forWhom = null, via = null, through = null) {
  const said = oneLine(comment);
  const who = forWhom && through ? `${username} (${through})` : username;
  const behalf = `${forWhom ? `, for ${forWhom}` : ''}${via ? `, in ${via}` : ''}`;
  const place = progress?.place ? `, ${progress.place}` : '';
  const count = progress && progress.required > 1 ? `, ${progress.count} of ${progress.required}` : '';
  return `changed: [${vote === 'approve' ? 'approved' : 'rejected'} by ${who}${behalf}${place}${count}]${said ? ` ${said}` : ''}`;
}

// the person a vote counts for : the user the voter stood in for, else the voter
const PERSON = "COALESCE(on_behalf_of, CONCAT(user_type, '/', `user`))";

/**
 * How long an approval waits before it times out, in seconds : a whole number above 0, else 0
 * (it waits until someone decides), as AWX's and Ascender's timeout.
 *
 * Args:
 *   approval (object|null): the approval.
 *
 * Returns:
 *   number: the seconds, 0 for none.
 */
export function timeoutOf(approval) {
  const n = Number(approval?.timeout);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * What a timed out approval becomes : approved when it says so (onTimeout: approve), else
 * rejected, as Ascender's on_timeout (deny, its word for reject, is read as reject).
 *
 * Args:
 *   approval (object|null): the approval.
 *
 * Returns:
 *   string: approve or reject.
 */
export function onTimeoutOf(approval) {
  return approval?.onTimeout === 'approve' ? 'approve' : 'reject';
}

/**
 * The output line of an approval that timed out, as Ascender says it.
 *
 * Args:
 *   outcome (string): approve or reject.
 *   seconds (number): the timeout.
 *
 * Returns:
 *   string: e.g. "changed: [automatically approved after 7200 seconds]".
 */
export function timeoutLine(outcome, seconds) {
  return outcome === 'approve'
    ? `changed: [automatically approved after ${seconds} seconds]`
    : `changed: [expired after ${seconds} seconds]`;
}

/**
 * How many distinct approvers an approval needs : its required (a whole number of at least 1),
 * else 1. No upper limit, as Ascender's required_approvals.
 *
 * Args:
 *   approval (object|null): the approval as stored on the job.
 *
 * Returns:
 *   number: the approvers needed.
 */
export function requiredOf(approval) {
  const n = Number(approval?.required);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/**
 * A whole number from a query value, within bounds, the fallback when it is none.
 *
 * Args:
 *   value (any): the query's value.
 *   fallback (number): when there is none, or it is not a number.
 *   max (number): the most it may be.
 *
 * Returns:
 *   number: the number.
 */
function boundedInt(value, fallback, max) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(n, max);
}

// ─── the model ───────────────────────────────────────────────────────────────

const ApprovalVote = {
  /**
   * An approval as a job begins to wait for it : a round of its own and the moment it was asked,
   * added to a copy, and when it expires when it has a timeout. The votes of this wait are kept
   * by that round.
   *
   * Args:
   *   approval (object): the approval (a form's, a step's, a workflow node's).
   *   now (Date): the moment it begins to wait (now when not given).
   *
   * Returns:
   *   object: a copy with round (a uuid), asked (an ISO time) and expires (an ISO time, for an
   *     approval with a timeout only).
   */
  newRound(approval, now = new Date()) {
    const round = { ...(approval || {}), round: randomUUID(), asked: now.toISOString() };
    delete round.expires;
    delete round.timedOut;
    const seconds = timeoutOf(approval);
    if (seconds) round.expires = new Date(now.getTime() + seconds * 1000).toISOString();
    return round;
  },

  /**
   * Keeps a vote on a job waiting for approval.
   *
   * Args:
   *   job (object): the job row voted on (id, form).
   *   approval (object|null): its approval, as stored on the job (title, round).
   *   user (object): who voted, its username and type.
   *   vote (string): approve or reject.
   *   comment (any): what they said, optional.
   *   onBehalfOf (string|null): the user the voter votes for as their delegate (type/username,
   *     models/approvalDelegation.model.js) ; none for a vote of their own.
   *   onBehalfVia (string|null): the group or role that delegation reached the voter through ;
   *     none for one to them by name.
   *
   * Returns:
   *   Promise<object>: the vote kept (job_id, round, form, title, user, user_type, vote, comment,
   *     on_behalf_of, on_behalf_via).
   *
   * Raises:
   *   BadRequestError: the vote is not approve or reject.
   *   ConflictError: this user already voted on this approval, or someone already voted for the
   *     user they stand in for (code ALREADY_VOTED).
   */
  async record({ job, approval, user, vote, comment, onBehalfOf = null, onBehalfVia = null }) {
    if (!VOTES.includes(vote)) throw new Errors.BadRequestError(`A vote is approve or reject, not '${vote}'`);
    const row = {
      job_id: Number(job.id),
      round: String(approval?.round || ''),
      form: job.form ?? null,
      title: approval?.title ? String(approval.title) : null,
      user: String(user?.username || ''),
      user_type: String(user?.type || 'local'),
      vote,
      comment: commentOf(comment),
      ...(onBehalfOf ? { on_behalf_of: String(onBehalfOf) } : {}),
      ...(onBehalfOf && onBehalfVia ? { on_behalf_via: String(onBehalfVia) } : {}),
    };
    try {
      await mysql.do('INSERT INTO AnsibleForms.`approval_votes` SET ?', row);
    } catch (err) {
      if (err?.code === 'ER_DUP_ENTRY' || /Duplicate entry/i.test(String(err?.message || err))) {
        throw Object.assign(new Errors.ConflictError(`${row.user} already voted on job ${row.job_id}`), { code: 'ALREADY_VOTED' });
      }
      throw err;
    }
    return row;
  },

  /**
   * How many distinct users approved a job in one round : what the quorum counts. A delegate's
   * vote counts for the user they stood in for, so a user counts once, whoever voted for them.
   *
   * Args:
   *   jobId (number|string): the job.
   *   round (string): the round, as its approval holds it ('' for a job that waited before).
   *
   * Returns:
   *   Promise<number>: the approvers.
   */
  async approvalsIn(jobId, round) {
    const rows = await mysql.do(
      `SELECT COUNT(DISTINCT ${PERSON}) AS approvals FROM AnsibleForms.\`approval_votes\` WHERE job_id = ? AND round = ? AND vote = 'approve'`,
      [Number(jobId), String(round || '')],
    );
    return Number(rows?.[0]?.approvals || 0);
  },

  /**
   * Whether some people approved a job in one of some rounds : the stages its approval already
   * passed (four eyes across the stages, lib/approvalStages.js). A person approved when they voted,
   * for themselves or for another, or when a delegate voted for them.
   *
   * Args:
   *   jobId (number|string): the job.
   *   rounds (string[]): the rounds.
   *   people (string[]): the people, type/username (a voter and the user they vote for).
   *
   * Returns:
   *   Promise<boolean>: true when one of them approved in one of them.
   */
  async approvedIn(jobId, rounds, people) {
    const list = (rounds || []).filter(Boolean);
    const who = (people || []).filter(Boolean);
    if (!list.length || !who.length) return false;
    const rows = await mysql.do(
      "SELECT COUNT(*) AS n FROM AnsibleForms.`approval_votes` WHERE job_id = ? AND round IN (?) AND vote = 'approve' AND (CONCAT(user_type, '/', `user`) IN (?) OR on_behalf_of IN (?))",
      [Number(jobId), list, who, who],
    );
    return Number(rows?.[0]?.n || 0) > 0;
  },

  /**
   * Whether someone already voted for a user in a round : the user themselves, or a delegate for
   * them. A user's vote is given once per approval point, whoever gives it.
   *
   * Args:
   *   jobId (number|string): the job.
   *   round (string): the round.
   *   person (string): the user, type/username.
   *
   * Returns:
   *   Promise<object|null>: the vote ({ user, user_type, on_behalf_of }), null when none.
   */
  async votedFor(jobId, round, person) {
    const rows = await mysql.do(
      `SELECT \`user\`, user_type, on_behalf_of FROM AnsibleForms.\`approval_votes\` WHERE job_id = ? AND round = ? AND ${PERSON} = ? LIMIT 1`,
      [Number(jobId), String(round || ''), String(person)],
    );
    return rows?.[0] || null;
  },

  /**
   * The jobs among some that a user already voted on in their current round : they are not asked
   * again (the header's count of approvals, the jobs list).
   *
   * Args:
   *   user (object): the user, its username and type.
   *   jobs (object[]): the jobs waiting ({ id, approval }, the approval as stored : a JSON text
   *     or an object).
   *
   * Returns:
   *   Promise<Set<number>>: the ids of those the user voted on.
   */
  async votedBy(user, jobs) {
    const waiting = (jobs || []).filter((j) => j && j.id !== undefined && j.id !== null);
    if (!user?.username || !waiting.length) return new Set();
    const rows = await mysql.do(
      'SELECT job_id, round FROM AnsibleForms.`approval_votes` WHERE `user` = ? AND user_type = ? AND job_id IN (?)',
      [String(user.username), String(user.type || 'local'), waiting.map((j) => Number(j.id))],
    );
    const roundOf = new Map(
      waiting.map((j) => {
        let approval = j.approval;
        if (typeof approval === 'string') {
          try {
            approval = JSON.parse(approval);
          } catch {
            approval = null;
          }
        }
        // an approval of several stages keeps the round of the one running in current
        return [Number(j.id), String(approval?.current?.round || approval?.round || '')];
      }),
    );
    return new Set((rows || []).filter((r) => roundOf.get(Number(r.job_id)) === String(r.round || '')).map((r) => Number(r.job_id)));
  },

  /**
   * The votes on one job, oldest first : every approval point it waited at.
   *
   * Args:
   *   jobId (number|string): the job.
   *
   * Returns:
   *   Promise<object[]>: the votes.
   */
  async forJob(jobId) {
    const rows = await mysql.do(
      `SELECT ${COLUMNS} FROM AnsibleForms.\`approval_votes\` WHERE job_id = ? ORDER BY created_at, id`,
      [Number(jobId)],
    );
    return rows || [];
  },

  /**
   * Every vote, newest first, a page at a time : the trail across jobs (GET /api/v2/approval-votes).
   * The search matches the form, the approval's title, the voter or the comment, as Ascender's.
   *
   * Args:
   *   filter (object): search (text), user, vote (approve or reject), job (an id), limit, offset.
   *
   * Returns:
   *   Promise<object>: { records, total }.
   *
   * Raises:
   *   BadRequestError: a vote that is not approve or reject, or a job that is not a number.
   */
  async list({ search, user, vote, job, limit, offset } = {}) {
    const where = [];
    const params = [];
    if (typeof search === 'string' && search.trim()) {
      const like = `%${search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push('(form LIKE ? OR title LIKE ? OR `user` LIKE ? OR comment LIKE ?)');
      params.push(like, like, like, like);
    }
    if (typeof user === 'string' && user) {
      where.push('`user` = ?');
      params.push(user);
    }
    if (vote !== undefined && vote !== '') {
      if (!VOTES.includes(vote)) throw new Errors.BadRequestError(`A vote is approve or reject, not '${vote}'`);
      where.push('vote = ?');
      params.push(vote);
    }
    if (job !== undefined && job !== '') {
      if (!/^\d+$/.test(String(job))) throw new Errors.BadRequestError(`A job is a number, not '${job}'`);
      where.push('job_id = ?');
      params.push(Number(job));
    }
    const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const size = boundedInt(limit, PAGE_SIZE, MAX_PAGE_SIZE) || PAGE_SIZE;
    const from = boundedInt(offset, 0, Number.MAX_SAFE_INTEGER);
    const records = await mysql.do(
      `SELECT ${COLUMNS} FROM AnsibleForms.\`approval_votes\`${clause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, size, from],
    );
    const counted = await mysql.do(`SELECT COUNT(*) AS total FROM AnsibleForms.\`approval_votes\`${clause}`, params);
    return { records: records || [], total: Number(counted?.[0]?.total || 0) };
  },
};

export default ApprovalVote;
