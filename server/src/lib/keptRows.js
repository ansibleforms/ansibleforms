/******************************************************************/
/*                                                                */
/*  The tables of the observability that keep themselves small :  */
/*  their texts cut to their columns, and their rows older than   */
/*  KEEP_DAYS removed as new ones come.                           */
/*                                                                */
/******************************************************************/
import mysql from '../models/db.model.js';
import { KEEP_DAYS } from './keptDays.js';

// how often the old rows are removed
const PRUNE_MS = 24 * 60 * 60 * 1000;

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
export function cutText(value, max) {
  const text = value === null || value === undefined ? '' : String(value);
  return text ? text.slice(0, max) : null;
}

/**
 * What removes a table's rows older than KEEP_DAYS, once a day at most in this process.
 *
 * Args:
 *   table (string): the table, quoted.
 *   column (string): the column of a row's time.
 *
 * Returns:
 *   Function: () => a promise, settled once they are removed ; rejected when the database refused.
 */
export function pruner(table, column) {
  let prunedAt = 0;
  return async () => {
    if (Date.now() - prunedAt < PRUNE_MS) return;
    prunedAt = Date.now();
    await mysql.do(`DELETE FROM ${table} WHERE ${column} < NOW() - INTERVAL ? DAY`, [KEEP_DAYS], true);
  };
}
