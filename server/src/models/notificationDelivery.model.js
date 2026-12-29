'use strict';
/******************************************************************/
/*                                                                */
/*  Notification deliveries : each notification the app sent to a */
/*  channel, or could not, one row per channel (Observability >   */
/*  Insights > Deliveries). What it was about, its addresses and  */
/*  why it failed are kept, never the message itself.             */
/*                                                                */
/*  The table keeps itself small : the rows older than KEEP_DAYS  */
/*  go as new ones come, once a day at most.                      */
/*                                                                */
/******************************************************************/
import mysql from './db.model.js';
import { KEEP_DAYS } from '../lib/keptDays.js';
import logger from '../lib/logger.js';

const TABLE = 'AnsibleForms.`notification_deliveries`';

// ─── limits ──────────────────────────────────────────────────────────────────

// how long a delivery is kept, and how often the old ones are removed
export { KEEP_DAYS };
const PRUNE_MS = 24 * 60 * 60 * 1000;
// the column's size of the addresses and of the reason
const MAX_TEXT = 1000;

// ─── helpers ─────────────────────────────────────────────────────────────────

/**
 * A text cut to its column's size.
 *
 * Args:
 *   value (any): the text.
 *   max (number): the most characters kept.
 *
 * Returns:
 *   string|null: the text, or null for none.
 */
function cut(value, max) {
  const text = value === null || value === undefined ? '' : String(value);
  return text ? text.slice(0, max) : null;
}

// when the old ones were last removed, by this process
let prunedAt = 0;

/**
 * Removes the deliveries older than KEEP_DAYS, once a day at most.
 *
 * Returns:
 *   Promise<void>: settles once they are removed.
 *
 * Raises:
 *   Error: the database refused.
 */
async function prune() {
  if (Date.now() - prunedAt < PRUNE_MS) return;
  prunedAt = Date.now();
  await mysql.do(`DELETE FROM ${TABLE} WHERE created_at < NOW() - INTERVAL ? DAY`, [KEEP_DAYS], true);
}

// ─── the deliveries ──────────────────────────────────────────────────────────

const NotificationDelivery = {
  /**
   * Keeps one delivery. Never throws : a notification, and the job behind it, never fail on it.
   *
   * Args:
   *   delivery (object): { channel (its name), type, event, jobId, recipients (string[]),
   *     outcome (sent, failed or skipped), error }.
   *
   * Returns:
   *   Promise<void>: settles once it is kept, or its failure is in the log.
   */
  async record({ channel = null, type = null, event = null, jobId = null, recipients = [], outcome, error = null }) {
    try {
      const job = Number(jobId) || null;
      await mysql.do(
        `INSERT INTO ${TABLE} (channel, type, event, job_id, form, recipients, outcome, error) VALUES (?, ?, ?, ?, (SELECT form FROM AnsibleForms.\`jobs\` WHERE id = ?), ?, ?, ?)`,
        [cut(channel, 250), cut(type, 20), cut(event, 50), job, job, cut((recipients || []).filter(Boolean).join(', '), MAX_TEXT), outcome, cut(error, MAX_TEXT)],
        true,
      );
      await prune();
    } catch (err) {
      logger.warning(`Could not keep a notification's delivery: ${err.message || err}`);
    }
  },

  /**
   * The deliveries since a moment, the last ones first.
   *
   * Args:
   *   since (Date): the oldest one's time.
   *   limit (number): the most rows read.
   *   visible (object|null): { sql, params } the jobs the caller may see, on the alias j
   *     (visibleJobs, job.model.js) ; null for a caller who sees every job, and with them the
   *     deliveries whose job is gone.
   *   until (Date|null): the moment they end ; null for now.
   *
   * Returns:
   *   Promise<object[]>: { id, created_at, channel, type, event, job_id, form, recipients,
   *     outcome, error, job_exists }.
   *
   * Raises:
   *   Error: the database could not be read.
   */
  async list(since, limit, visible = null, until = null) {
    return (
      (await mysql.do(
        `SELECT d.id, d.created_at, d.channel, d.type, d.event, d.job_id, d.form, d.recipients, d.outcome, d.error, j.id IS NOT NULL AS job_exists FROM ${TABLE} d LEFT JOIN AnsibleForms.\`jobs\` j ON j.id = d.job_id WHERE d.created_at >= ?${until ? ' AND d.created_at < ?' : ''}${visible ? ` AND ${visible.sql}` : ''} ORDER BY d.id DESC LIMIT ?`,
        [since, ...(until ? [until] : []), ...(visible ? visible.params : []), limit],
        true,
      )) || []
    );
  },
};

export default NotificationDelivery;
