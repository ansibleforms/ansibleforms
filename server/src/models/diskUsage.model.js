'use strict';
/******************************************************************/
/*                                                                */
/*  Disk usage : how full the disk the app writes to was, and     */
/*  what each persistent folder held, a row a day each            */
/*  (Observability > Resources > Storage). A day's row says what  */
/*  was measured last in it ; those older than KEEP_DAYS go.      */
/*                                                                */
/******************************************************************/
import mysql from './db.model.js';
import { KEEP_DAYS } from '../lib/keptDays.js';

const TABLE = 'AnsibleForms.`disk_usage`';
const FOLDERS = 'AnsibleForms.`folder_usage`';
export { KEEP_DAYS };

const DiskUsage = {
  /**
   * Keeps today's measure, over the one before it.
   *
   * Args:
   *   disk (object): { totalBytes, usedBytes } (readDisk, lib/resources.js).
   *
   * Returns:
   *   Promise<void>: settles once it is kept.
   *
   * Raises:
   *   Error: the database refused.
   */
  async keep({ totalBytes, usedBytes }) {
    await mysql.do(
      `INSERT INTO ${TABLE} (day, total_bytes, used_bytes) VALUES (CURDATE(), ?, ?) ON DUPLICATE KEY UPDATE total_bytes = ?, used_bytes = ?`,
      [totalBytes, usedBytes, totalBytes, usedBytes],
      true,
    );
  },

  /**
   * Keeps today's measure of the folders, over the one before it.
   *
   * Args:
   *   folders (object[]): as lib/storage.js measures them.
   *
   * Returns:
   *   Promise<void>: settles once it is kept.
   *
   * Raises:
   *   Error: the database refused.
   */
  async keepFolders(folders) {
    const json = JSON.stringify(folders);
    await mysql.do(`INSERT INTO ${FOLDERS} (day, folders) VALUES (CURDATE(), ?) ON DUPLICATE KEY UPDATE folders = ?`, [json, json], true);
  },

  /**
   * Removes the days older than KEEP_DAYS.
   *
   * Returns:
   *   Promise<void>: settles once they are removed.
   *
   * Raises:
   *   Error: the database refused.
   */
  async prune() {
    for (const table of [TABLE, FOLDERS]) await mysql.do(`DELETE FROM ${table} WHERE day < CURDATE() - INTERVAL ? DAY`, [KEEP_DAYS], true);
  },

  /**
   * The last days kept, the oldest first ; a day the app was off has none.
   *
   * Args:
   *   days (number): how many, today among them.
   *
   * Returns:
   *   Promise<object[]>: { day (YYYY-MM-DD), totalBytes, usedBytes, folders (object[], none when
   *     they were not measured that day) }.
   *
   * Raises:
   *   Error: the database could not be read.
   */
  async list(days) {
    const rows = await mysql.do(
      `SELECT DATE_FORMAT(d.day, '%Y-%m-%d') AS day, d.total_bytes, d.used_bytes, f.folders FROM ${TABLE} d LEFT JOIN ${FOLDERS} f ON f.day = d.day WHERE d.day > CURDATE() - INTERVAL ? DAY ORDER BY d.day`,
      [days],
      true,
    );
    return (rows || []).map((r) => ({
      day: r.day,
      totalBytes: Number(r.total_bytes),
      usedBytes: Number(r.used_bytes),
      folders: r.folders ? JSON.parse(r.folders) : [],
    }));
  },
};

export default DiskUsage;
