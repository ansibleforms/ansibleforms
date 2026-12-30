'use strict';
/******************************************************************/
/*                                                                */
/*  Repository operations : each pull (a clone and a reset too)   */
/*  and each push of a repository, one row each (Observability >  */
/*  Connections > Repositories) : who or what started it, how     */
/*  long it took and why it failed.                               */
/*                                                                */
/*  The table keeps itself small : the rows older than KEEP_DAYS  */
/*  go as new ones come, once a day at most.                      */
/*                                                                */
/******************************************************************/
import mysql from './db.model.js';
import appConfig from '../../config/app.config.js';
import { KEEP_DAYS } from '../lib/keptDays.js';
import { cutText, pruner } from '../lib/keptRows.js';
import logger from '../lib/logger.js';

const TABLE = 'AnsibleForms.`repository_operations`';

export { KEEP_DAYS };
// the column's size of the reason
const MAX_ERROR = 1000;
// the reason of one whose node went away : the page has its own words for it
export const INTERRUPTED = 'interrupted';
const prune = pruner(TABLE, 'started_at');

// ─── why one failed ──────────────────────────────────────────────────────────

// the lines git and ssh say it in, git's own word taken off
const GIT_ERROR = /^(?:remote: )?(?:fatal|error): */i;

/**
 * Why a pull or a push failed, in a line : git's first error, else the last line it wrote. Any user or
 * token in an address is taken out, whatever the output already hides.
 *
 * Args:
 *   output (string): the operation's output, its password hidden (Repository.maskSecrets).
 *
 * Returns:
 *   string: the reason, '' for an empty output.
 */
export function operationError(output) {
  const lines = String(output ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const line = lines.find((l) => GIT_ERROR.test(l)) || lines.at(-1) || '';
  return line.replace(GIT_ERROR, '').replace(/:\/\/[^\s/]*@/g, '://');
}

// ─── the operations ──────────────────────────────────────────────────────────

const RepositoryOperation = {
  /**
   * Keeps one operation, unless the observability is off. Never throws : a pull or a push never fails
   * on it.
   *
   * Args:
   *   operation (object): { repository, action (pull, clone, reset or push), by ({ user } or what
   *     started it : schedule, start, workflow, unknown ; a change of the settings without it),
   *     startedAt (milliseconds or a Date), status (success or failed), output, interrupted (its node
   *     went away : nobody knows how long it took) }.
   *
   * Returns:
   *   Promise<void>: settles once it is kept, or its failure is in the log.
   */
  async record({ repository, action, by = 'settings', startedAt, status, output = '', interrupted = false }) {
    try {
      // switched off : only the old ones go
      if (appConfig.showObservability === false) return await prune();
      const user = cutText(by?.user, 250);
      const source = typeof by === 'string' ? by : user ? 'user' : 'settings';
      const error = interrupted ? INTERRUPTED : operationError(output);
      const took = interrupted ? null : Math.max(0, Date.now() - startedAt);
      await mysql.do(
        `INSERT INTO ${TABLE} (started_at, repository, action, source, user, duration_ms, status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [new Date(startedAt), cutText(repository, 250), action, source, user, took, status, status === 'failed' ? cutText(error, MAX_ERROR) : null],
        true,
      );
      await prune();
    } catch (err) {
      logger.warning(`Could not keep the ${action} of repository '${repository}': ${err.message || err}`);
    }
  },

  /**
   * The operations of a period, the last ones first.
   *
   * Args:
   *   from (Date): the period's start.
   *   to (Date|null): the moment it ends ; null for now.
   *   limit (number): the most rows read.
   *
   * Returns:
   *   Promise<object[]>: { id, started_at, repository, action, source, user, duration_ms, status, error }.
   *
   * Raises:
   *   Error: the database could not be read.
   */
  async list(from, to, limit) {
    return (
      (await mysql.do(
        `SELECT id, started_at, repository, action, source, user, duration_ms, status, error FROM ${TABLE} WHERE started_at >= ?${to ? ' AND started_at < ?' : ''} ORDER BY started_at DESC, id DESC LIMIT ?`,
        [from, ...(to ? [to] : []), limit],
        true,
      )) || []
    );
  },

  /**
   * The operations of a period counted by the hour : more than a list gives are counted too.
   *
   * Args:
   *   from (Date): the period's start.
   *   to (Date|null): the moment it ends ; null for now.
   *
   * Returns:
   *   Promise<object[]>: { hour (from the period's start), push (1 for the pushes), status, count,
   *     milliseconds (together) }.
   *
   * Raises:
   *   Error: the database could not be read.
   */
  async countByHour(from, to) {
    return (
      (await mysql.do(
        `SELECT TIMESTAMPDIFF(HOUR, CAST(? AS DATETIME), started_at) AS hour, action = 'push' AS push, status, COUNT(*) AS count, SUM(duration_ms) AS milliseconds FROM ${TABLE} WHERE started_at >= ?${to ? ' AND started_at < ?' : ''} GROUP BY hour, push, status ORDER BY hour`,
        [from, from, ...(to ? [to] : [])],
        true,
      )) || []
    );
  },
};

export default RepositoryOperation;
