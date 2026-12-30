'use strict';
/******************************************************************/
/*                                                                */
/*  Approval decisions : how each approval a job waited for ended */
/*  (Observability > Insights > Approvals) : approved, rejected   */
/*  or timed out, who decided it and how long the job waited. An  */
/*  approval of several stages has one for each.                  */
/*                                                                */
/*  The votes (approvalVote.model.js) are the trail, kept for     */
/*  always ; these are figures : none is kept while the           */
/*  observability is off, and those older than KEEP_DAYS go as    */
/*  approvals end, kept or not.                                   */
/*                                                                */
/******************************************************************/
import mysql from './db.model.js';
import appConfig from '../../config/app.config.js';
import { KEEP_DAYS } from '../lib/keptDays.js';
import { cutText, pruner } from '../lib/keptRows.js';
import { currentOf, voteTitle } from '../lib/approvalStages.js';
import logger from '../lib/logger.js';

const TABLE = 'AnsibleForms.`approval_decisions`';

export { KEEP_DAYS };
// the column's size of the users and of the comment
const MAX_TEXT = 1000;
const prune = pruner(TABLE, 'decided_at');

// ─── helpers ─────────────────────────────────────────────────────────────────

/**
 * How long a job waited for the approval it waits on : since its stage running was asked.
 *
 * Args:
 *   approval (object): the approval as the job keeps it.
 *   now (Date): when it was decided.
 *
 * Returns:
 *   number|null: the seconds ; null when it does not say when it was asked.
 */
export function waitedSeconds(approval, now) {
  const asked = Date.parse((approval?.current || approval)?.asked);
  return Number.isFinite(asked) ? Math.max(0, Math.round((now.getTime() - asked) / 1000)) : null;
}

// ─── the decisions ───────────────────────────────────────────────────────────

const ApprovalDecision = {
  /**
   * Keeps how an approval ended, unless the observability is off. Never throws : an approval never
   * fails on it.
   *
   * Args:
   *   decision (object): { job (id, form), approval (as the job kept it while it waited), result
   *     (approve or reject), timedOut (nobody decided it), comment, now (Date, when it was decided) }.
   *
   * Returns:
   *   Promise<void>: settles once it is kept, or its failure is in the log.
   */
  async record({ job, approval, result, timedOut = false, comment = null, now = new Date() }) {
    const stage = currentOf(approval);
    if (!stage) return;
    try {
      // switched off : only the old ones go
      if (appConfig.showObservability === false) return await prune();
      // step 1 : who decided it : all who approved it when it needed several
      const votes = timedOut
        ? []
        : (await mysql.do(
            'SELECT `user`, on_behalf_of FROM AnsibleForms.`approval_votes` WHERE job_id = ? AND round = ? AND vote = ? ORDER BY id',
            [Number(job.id), String(stage.round || ''), result],
            true,
          )) || [];
      const all = (key) => cutText([...new Set(votes.map((v) => v[key]).filter(Boolean))].join(', '), MAX_TEXT);

      // step 2 : the decision
      await mysql.do(
        `INSERT INTO ${TABLE} (decided_at, job_id, form, title, result, timed_out, user, on_behalf_of, comment, waited_seconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [now, Number(job.id), cutText(job.form, 250), cutText(voteTitle(approval), 512), result, timedOut ? 1 : 0, all('user'), all('on_behalf_of'), cutText(comment, MAX_TEXT), waitedSeconds(approval, now)],
        true,
      );
      await prune();
    } catch (err) {
      logger.warning(`Could not keep how the approval of job ${job?.id} ended: ${err.message || err}`);
    }
  },

  /**
   * Fills the table, just made, with what the votes of the last KEEP_DAYS tell : the last vote of each
   * approval, without how long it took nor those that timed out, which no vote says. A job still
   * waiting is left out, and so is an approval of one that ended rejected or aborted : it may have
   * needed more than that vote. Nothing while the observability is off.
   *
   * Returns:
   *   Promise<void>: settles once it is filled.
   *
   * Raises:
   *   Error: the database refused.
   */
  async fillFromVotes() {
    if (appConfig.showObservability === false) return;
    await mysql.do(
      `INSERT INTO ${TABLE} (decided_at, job_id, form, title, result, user, on_behalf_of, comment) SELECT v.created_at, v.job_id, v.form, v.title, v.vote, v.\`user\`, v.on_behalf_of, LEFT(v.comment, ${MAX_TEXT}) FROM AnsibleForms.\`approval_votes\` v JOIN (SELECT MAX(id) AS id FROM AnsibleForms.\`approval_votes\` GROUP BY job_id, round) last ON last.id = v.id LEFT JOIN AnsibleForms.\`jobs\` j ON j.id = v.job_id WHERE v.created_at >= NOW() - INTERVAL ? DAY AND COALESCE(j.status, '') <> 'approve' AND NOT (v.vote = 'approve' AND COALESCE(j.status, '') IN ('rejected', 'aborted')) ORDER BY v.id`,
      [KEEP_DAYS],
    );
  },

  /**
   * The decisions since a moment, the last ones first.
   *
   * Args:
   *   since (Date): the oldest one's time.
   *   limit (number): the most rows read.
   *   visible (object|null): { sql, params } the jobs the caller may see, on the alias j
   *     (visibleJobs, job.model.js) ; null for a caller who sees every job, and with them the
   *     decisions whose job is gone.
   *   until (Date|null): the moment they end ; null for now.
   *
   * Returns:
   *   Promise<object[]>: { id, decided_at, job_id, form, title, result, timed_out, user,
   *     on_behalf_of, comment, waited_seconds, job_exists }.
   *
   * Raises:
   *   Error: the database could not be read.
   */
  async list(since, limit, visible = null, until = null) {
    return (
      (await mysql.do(
        `SELECT d.id, d.decided_at, d.job_id, d.form, d.title, d.result, d.timed_out, d.user, d.on_behalf_of, d.comment, d.waited_seconds, j.id IS NOT NULL AS job_exists FROM ${TABLE} d LEFT JOIN AnsibleForms.\`jobs\` j ON j.id = d.job_id WHERE d.decided_at >= ?${until ? ' AND d.decided_at < ?' : ''}${visible ? ` AND ${visible.sql}` : ''} ORDER BY d.decided_at DESC, d.id DESC LIMIT ?`,
        [since, ...(until ? [until] : []), ...(visible ? visible.params : []), limit],
        true,
      )) || []
    );
  },
};

export default ApprovalDecision;
