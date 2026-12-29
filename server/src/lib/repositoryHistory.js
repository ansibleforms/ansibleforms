'use strict';
/******************************************************************/
/*                                                                */
/*  Observability > Connections > Repositories : the pulls and    */
/*  the pushes of a period, counted by the hour, and the last     */
/*  ones with who or what started them and why they failed.       */
/*                                                                */
/******************************************************************/
import RepositoryOperation, { KEEP_DAYS } from '../models/repositoryOperation.model.js';
import { MAX_ROWS } from './insightLists.js';
import { oldestKept, periodStart } from './insights.js';

const HOUR_MS = 60 * 60 * 1000;

/**
 * Since when every operation is kept.
 *
 * Returns:
 *   Promise<string|null>: the moment, ISO ; null when there is nothing yet.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function operationsKeptSince() {
  const at = await oldestKept('SELECT MIN(started_at) AS at FROM AnsibleForms.`repository_operations`', KEEP_DAYS);
  return at ? new Date(at).toISOString() : null;
}

/**
 * The pulls and pushes of a period. The counts are of all of them, the list of the last ones : a
 * repository pulled every few minutes has more in a week than a list gives.
 *
 * Args:
 *   user (object): the caller (each may see every repository's).
 *   from (string|undefined): the period's start, ISO.
 *   to (string|undefined): the moment it ends, ISO ; now without one.
 *
 * Returns:
 *   Promise<object>: { from, hours, totals, more, operations } :
 *     hours, { at, pulled, pushed, failed } for each hour with some, pulled and pushed those that succeeded ;
 *     totals, { pulls, pushes, failed, succeeded, milliseconds (the succeeded ones' together) } ;
 *     more, whether there are more than MAX_ROWS ; operations, the last ones (RepositoryOperation.list).
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function describeRepositories(user, from, to) {
  const start = periodStart(from);
  const end = to ? new Date(to) : null;
  const [counted, rows] = await Promise.all([
    RepositoryOperation.countByHour(start, end),
    RepositoryOperation.list(start, end, MAX_ROWS + 1),
  ]);

  const hours = new Map();
  const totals = { pulls: 0, pushes: 0, failed: 0, succeeded: 0, milliseconds: 0 };
  for (const row of counted) {
    const [count, isPush, isFailed] = [Number(row.count), !!Number(row.push), row.status === 'failed'];
    if (!hours.has(row.hour)) {
      const at = new Date(start.getTime() + Number(row.hour) * HOUR_MS).toISOString();
      hours.set(row.hour, { at, pulled: 0, pushed: 0, failed: 0 });
    }
    hours.get(row.hour)[isFailed ? 'failed' : isPush ? 'pushed' : 'pulled'] += count;
    totals[isPush ? 'pushes' : 'pulls'] += count;
    totals[isFailed ? 'failed' : 'succeeded'] += count;
    // (one that fails at once says nothing of how long it takes)
    if (!isFailed) totals.milliseconds += Number(row.milliseconds) || 0;
  }
  return {
    from: start.toISOString(),
    hours: [...hours.values()],
    totals,
    more: rows.length > MAX_ROWS,
    operations: rows.slice(0, MAX_ROWS),
  };
}
