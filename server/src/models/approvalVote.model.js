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
const COLUMNS = 'id, job_id, round, form, title, `user`, user_type, vote, comment, created_at';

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
 * The output line a vote prints in the job : who decided, and what they said.
 *
 * Args:
 *   vote (string): approve or reject.
 *   username (string): who voted.
 *   comment (string|null): what they said.
 *
 * Returns:
 *   string: e.g. "changed: [approved by alice] Looks right".
 */
export function voteLine(vote, username, comment) {
  const said = oneLine(comment);
  return `changed: [${vote === 'approve' ? 'approved' : 'rejected'} by ${username}]${said ? ` ${said}` : ''}`;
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
   * added to a copy. The votes of this wait are kept by that round.
   *
   * Args:
   *   approval (object): the approval (a form's, a step's, a workflow node's).
   *
   * Returns:
   *   object: a copy with round (a uuid) and asked (an ISO time).
   */
  newRound(approval) {
    return { ...(approval || {}), round: randomUUID(), asked: new Date().toISOString() };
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
   *
   * Returns:
   *   Promise<object>: the vote kept (job_id, round, form, title, user, user_type, vote, comment).
   *
   * Raises:
   *   BadRequestError: the vote is not approve or reject.
   *   ConflictError: this user already voted on this approval (code ALREADY_VOTED).
   */
  async record({ job, approval, user, vote, comment }) {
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
