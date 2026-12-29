'use strict';
/******************************************************************/
/*                                                                */
/*  Usage by the hour : the processor and the memory of each node */
/*  (resource_hours) and the HTTP requests it got and made        */
/*  (request_hours), for the history of Observability > Resources */
/*  > Compute, Memory and Network. Each node adds to its own rows */
/*  every minute (lib/usageHistory.js) ; those older than         */
/*  KEEP_DAYS go.                                                 */
/*                                                                */
/******************************************************************/
import mysql from './db.model.js';
import { KEEP_DAYS } from '../lib/keptDays.js';

const RESOURCES = 'AnsibleForms.`resource_hours`';
const REQUESTS = 'AnsibleForms.`request_hours`';

export { KEEP_DAYS };
export const HOUR_MS = 60 * 60 * 1000;
// from when the processor is busy, in percent
export const BUSY_PERCENT = 90;
// the most rows of paths and hosts a period gives, the latest hours first : a node's whole day, with the
// most told apart in each hour (lib/requestCounts.js)
export const MAX_NAMES = 5000;
// the column's size of a path or a host
const MAX_NAME = 250;
// a node's last minute is its present for this long
const PRESENT_MS = 3 * 60 * 1000;

/**
 * The hour a moment is in.
 *
 * Args:
 *   at (number): the moment, in milliseconds.
 *
 * Returns:
 *   Date: the hour's start.
 */
const hourOf = (at) => new Date(Math.floor(at / HOUR_MS) * HOUR_MS);
const iso = (at) => new Date(at).toISOString();
const tenth = (n) => Math.round(n * 10) / 10;

const UsageHour = {
  // ─── the processor and the memory ──────────────────────────────────────────

  /**
   * Adds a minute to its hour.
   *
   * Args:
   *   node (string): the node measured.
   *   minute (object): { at (ms), cpu, memory, appMemory }, the averages of its samples in percent.
   *
   * Returns:
   *   Promise<void>: settles once it is kept.
   *
   * Raises:
   *   Error: the database refused.
   */
  async addMinute(node, { at, cpu, memory, appMemory }) {
    const when = new Date(at);
    // (when the highest was goes before the highest itself : an assignment sees those before it)
    await mysql.do(
      `INSERT INTO ${RESOURCES} (hour, node, minutes, cpu_sum, memory_sum, app_memory_sum, cpu_highest, cpu_highest_at, memory_highest, memory_highest_at, busy_minutes, cpu_last, memory_last, last_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE minutes = minutes + 1, cpu_sum = cpu_sum + VALUES(cpu_sum), memory_sum = memory_sum + VALUES(memory_sum), app_memory_sum = app_memory_sum + VALUES(app_memory_sum), cpu_highest_at = IF(VALUES(cpu_highest) > cpu_highest, VALUES(cpu_highest_at), cpu_highest_at), cpu_highest = GREATEST(cpu_highest, VALUES(cpu_highest)), memory_highest_at = IF(VALUES(memory_highest) > memory_highest, VALUES(memory_highest_at), memory_highest_at), memory_highest = GREATEST(memory_highest, VALUES(memory_highest)), busy_minutes = busy_minutes + VALUES(busy_minutes), cpu_last = VALUES(cpu_last), memory_last = VALUES(memory_last), last_at = VALUES(last_at)`,
      [hourOf(at), node, cpu, memory, appMemory, cpu, when, memory, when, cpu >= BUSY_PERCENT ? 1 : 0, cpu, memory, when],
      true,
    );
  },

  /**
   * The hours measured since a moment, a row per node.
   *
   * Args:
   *   from (Date): the first one's start.
   *
   * Returns:
   *   Promise<object[]>: { at, node, minutes, busyMinutes, cpu and memory ({ average, highest, highestAt,
   *     now (its last minute, null for one that no longer says) }), appMemory (its average) }, the oldest first.
   *
   * Raises:
   *   Error: the database could not be read.
   */
  async listResources(from) {
    const rows = (await mysql.do(`SELECT * FROM ${RESOURCES} WHERE hour >= ? ORDER BY hour, node`, [from], true)) || [];
    return rows.map((r) => {
      const present = Date.now() - new Date(r.last_at).getTime() < PRESENT_MS;
      const part = (key) => ({
        average: tenth(r[`${key}_sum`] / r.minutes),
        highest: tenth(r[`${key}_highest`]),
        highestAt: iso(r[`${key}_highest_at`]),
        now: present ? tenth(r[`${key}_last`]) : null,
      });
      return {
        at: iso(r.hour),
        node: r.node,
        minutes: r.minutes,
        busyMinutes: r.busy_minutes,
        cpu: part('cpu'),
        memory: part('memory'),
        appMemory: tenth(r.app_memory_sum / r.minutes),
      };
    });
  },

  // ─── the requests ──────────────────────────────────────────────────────────

  /**
   * Adds requests to their hours.
   *
   * Args:
   *   node (string): the node that counted them.
   *   counts (object[]): { hour (its start, ms), way (in or out), name, requests, failed, ended, ms, highest }.
   *
   * Returns:
   *   Promise<void>: settles once they are kept, all or none.
   *
   * Raises:
   *   Error: the database refused.
   */
  async addRequests(node, counts) {
    if (!counts.length) return;
    await mysql.do(
      `INSERT INTO ${REQUESTS} (hour, way, name, node, requests, failed, ended, ms, highest_ms) VALUES ${counts.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')} ON DUPLICATE KEY UPDATE requests = requests + VALUES(requests), failed = failed + VALUES(failed), ended = ended + VALUES(ended), ms = ms + VALUES(ms), highest_ms = GREATEST(highest_ms, VALUES(highest_ms))`,
      counts.flatMap((c) => [new Date(c.hour), c.way, c.name.slice(0, MAX_NAME), node, c.requests, c.failed, c.ended, c.ms, c.highest]),
      true,
    );
  },

  /**
   * The requests since a moment by the hour, every node's together.
   *
   * Args:
   *   from (Date): the first hour's start.
   *
   * Returns:
   *   Promise<object[]>: { at, way, requests, failed, ended, ms, highestMs (the slowest one's, 0 when none was timed) },
   *     the oldest first.
   *
   * Raises:
   *   Error: the database could not be read.
   */
  async listRequests(from) {
    const rows = await mysql.do(
      `SELECT hour, way, SUM(requests) AS requests, SUM(failed) AS failed, SUM(ended) AS ended, SUM(ms) AS ms, MAX(highest_ms) AS highest_ms FROM ${REQUESTS} WHERE hour >= ? GROUP BY hour, way ORDER BY hour, way`,
      [from],
      true,
    );
    return (rows || []).map((r) => ({
      at: iso(r.hour),
      way: r.way,
      requests: Number(r.requests),
      failed: Number(r.failed),
      ended: Number(r.ended),
      ms: Math.round(Number(r.ms)),
      highestMs: Math.round(Number(r.highest_ms)),
    }));
  },

  /**
   * What was requested in a period, by the hour : its paths and hosts, every node's together.
   *
   * Args:
   *   from (Date): its start.
   *   to (Date): its end, not of it.
   *
   * Returns:
   *   Promise<object[]>: { at (the hour's start), way, name (empty : the ones not told apart), requests,
   *     failed, averageMs (null when none was timed) }, the latest hour first, in it the most requested.
   *
   * Raises:
   *   Error: the database could not be read.
   */
  async listNames(from, to) {
    const rows = await mysql.do(
      `SELECT hour, way, name, SUM(requests) AS requests, SUM(failed) AS failed, SUM(ended) AS ended, SUM(ms) AS ms FROM ${REQUESTS} WHERE hour >= ? AND hour < ? GROUP BY hour, way, name ORDER BY hour DESC, SUM(requests) DESC, name LIMIT ?`,
      [from, to, MAX_NAMES],
      true,
    );
    return (rows || []).map((r) => ({
      at: iso(r.hour),
      way: r.way,
      name: r.name,
      requests: Number(r.requests),
      failed: Number(r.failed),
      averageMs: Number(r.ended) ? Math.round(Number(r.ms) / Number(r.ended)) : null,
    }));
  },

  /**
   * Removes the hours older than KEEP_DAYS.
   *
   * Returns:
   *   Promise<void>: settles once they are removed.
   *
   * Raises:
   *   Error: the database refused.
   */
  async prune() {
    const before = new Date(Date.now() - KEEP_DAYS * 24 * HOUR_MS);
    await mysql.do(`DELETE FROM ${RESOURCES} WHERE hour < ?`, [before], true);
    await mysql.do(`DELETE FROM ${REQUESTS} WHERE hour < ?`, [before], true);
  },
};

export default UsageHour;
