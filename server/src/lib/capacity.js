// Whether the runners keep up (Observability > Connections, GET /api/v2/system/capacity) : the
// jobs each runner and builder runs now out of its slots, those that wait for one, and how the last
// hour went.
//
// The slots are what the runner said last (lib/topology.js). The jobs are counted in the database, so
// every controller node says the same. An AnsibleForms runner's job waits while no host is on it : the
// runner that takes a job writes its own there (runners/rteHub.js). Any other product (AWX, Jenkins ...)
// has a queue of its own, which it does not tell : its jobs all count as running.
//
// The last hour is counted all the time, every SAMPLE_MS, and kept in this process's memory : a
// restart starts it again.
import mysql from "../models/db.model.js";
import { describeTopology } from "./topology.js";
import helpers from "./common.js";
import logger from "./logger.js";

export const SAMPLE_MS = 15000;
export const HISTORY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 3600 * 1000;

// { at, jobs : Map runner name -> its jobs, running and waiting }, the oldest first
const history = [];
let timer = null;

/**
 * The jobs on each runner now.
 *
 * Returns:
 *   Promise<Map<string, object>>: runner name -> { jobs, unclaimed }, unclaimed those no host took yet.
 */
async function openJobs() {
  const rows = await mysql.do(
    "SELECT runner, COUNT(*) AS jobs, SUM(host IS NULL) AS unclaimed FROM AnsibleForms.`jobs` WHERE status='running' AND runner IS NOT NULL GROUP BY runner",
    undefined,
    true
  );
  return new Map((rows || []).map((r) => [r.runner, { jobs: Number(r.jobs), unclaimed: Number(r.unclaimed) }]));
}

/**
 * The jobs that ended on each runner in the last 24 hours.
 *
 * Returns:
 *   Promise<Map<string, object>>: runner name -> { jobs, failed }.
 */
async function endedJobs() {
  const rows = await mysql.do(
    "SELECT runner, COUNT(*) AS jobs, SUM(status='failed') AS failed FROM AnsibleForms.`jobs` WHERE runner IS NOT NULL AND `end` >= ? GROUP BY runner",
    [new Date(Date.now() - DAY_MS)],
    true
  );
  return new Map((rows || []).map((r) => [r.runner, { jobs: Number(r.jobs), failed: Number(r.failed) }]));
}

/**
 * Counts the jobs on each runner and adds them to the history ; what is older than HISTORY_MS goes.
 *
 * Returns:
 *   Promise<void>
 */
export async function sample() {
  const open = await openJobs();
  history.push({ at: new Date().toISOString(), jobs: new Map([...open].map(([name, o]) => [name, o.jobs])) });
  while (Date.now() - Date.parse(history[0].at) > HISTORY_MS) history.shift();
}

/**
 * Starts the samples, once per process.
 */
export function startCapacitySamples() {
  if (timer) return;
  const tick = () => {
    sample()
      .catch((err) => logger.debug(`The runners' jobs could not be counted: ${helpers.getError(err)}`))
      .finally(() => {
        timer = setTimeout(tick, SAMPLE_MS);
        timer.unref?.();
      });
  };
  timer = true;
  tick();
}

/**
 * The runners' capacity : those turned on, and one turned off while jobs are still on it.
 *
 * Args:
 *   fresh (boolean): every runner is asked again first (the page's Refresh).
 *
 * Returns:
 *   Promise<object>: { everySeconds, runners: [{ id, name, description, kind, state, maxJobs, unlimited,
 *     running, waiting, full, ended, failed, history }] }, in the topology's order : maxJobs null without a limit
 *     or when it is not known, unlimited tells the two apart ; ended and failed the jobs of the last 24
 *     hours ; history [{ at, jobs }], the oldest first and now the last.
 */
export async function describeCapacity(fresh = false) {
  const [topology, open, ended] = await Promise.all([describeTopology(fresh), openJobs(), endedJobs()]);
  const now = new Date().toISOString();
  const runners = [...topology.runners, ...topology.builders]
    .filter((r) => r.state !== "pending" && (r.enabled || open.has(r.name)))
    .map((r) => {
      const { jobs, unclaimed } = open.get(r.name) || { jobs: 0, unclaimed: 0 };
      // only an AnsibleForms runner or builder (it has a mode) says which jobs it took
      const waiting = r.mode ? unclaimed : 0;
      const running = jobs - waiting;
      const day = ended.get(r.name) || { jobs: 0, failed: 0 };
      return {
        id: r.id,
        name: r.name,
        description: r.description,
        kind: r.kind,
        state: r.state,
        maxJobs: r.maxJobs,
        unlimited: !!r.mode && r.connection === "connected" && !r.maxJobs,
        running,
        waiting,
        full: !!r.maxJobs && running >= r.maxJobs,
        ended: day.jobs,
        failed: day.failed,
        history: [...history.map((h) => ({ at: h.at, jobs: h.jobs.get(r.name) || 0 })), { at: now, jobs }],
      };
    });
  return { everySeconds: SAMPLE_MS / 1000, runners };
}

export default { describeCapacity, startCapacitySamples };
