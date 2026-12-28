// Whether the runners keep up (Observability > Connections, GET /api/v2/system/capacity) : the
// jobs each runner and builder runs now out of its slots, and those that wait for one.
//
// The slots are what the runner said last (lib/topology.js). The jobs are counted in the database, so
// every controller node says the same. An AnsibleForms runner's job waits while no host is on it : the
// runner that takes a job writes its own there (runners/rteHub.js). Any other product (AWX, Jenkins ...)
// has a queue of its own, which it does not tell : its jobs all count as running.
//
// They are counted all the time, every SAMPLE_MS, and kept in this process's memory until they are added
// to the hour's (lib/capacityHistory.js).
import mysql from "../models/db.model.js";
import { describeTopology } from "./topology.js";
import helpers from "./common.js";
import logger from "./logger.js";

export const SAMPLE_MS = 15000;
// how long a sample is kept : longer than it takes to add it to its hour
export const KEPT_MS = 5 * 60 * 1000;

// { at, jobs : Map runner name -> { jobs (running and waiting), unclaimed } }, the oldest first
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
 * Counts the jobs on each runner and adds them to the history ; what is older than KEPT_MS goes.
 *
 * Returns:
 *   Promise<void>
 */
export async function sample() {
  const jobs = await openJobs();
  history.push({ at: new Date().toISOString(), jobs });
  while (Date.now() - Date.parse(history[0].at) > KEPT_MS) history.shift();
}

/**
 * The samples taken since a moment, for the history by the hour (lib/capacityHistory.js).
 *
 * Args:
 *   since (number): the moment, in milliseconds.
 *
 * Returns:
 *   object[]: { at, jobs : Map runner name -> { jobs, unclaimed } }, the oldest first.
 */
export function samplesSince(since) {
  return history.filter((h) => Date.parse(h.at) >= since);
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
 *   Promise<object>: { runners: [{ id, name, description, kind, state, maxJobs, unlimited,
 *     running, waiting, full }] }, in the topology's order : maxJobs null without a limit or when it is not
 *     known, unlimited tells the two apart.
 */
export async function describeCapacity(fresh = false) {
  const [topology, open] = await Promise.all([describeTopology(fresh), openJobs()]);
  const runners = [...topology.runners, ...topology.builders]
    .filter((r) => r.state !== "pending" && (r.enabled || open.has(r.name)))
    .map((r) => {
      const { jobs, unclaimed } = open.get(r.name) || { jobs: 0, unclaimed: 0 };
      // only an AnsibleForms runner or builder (it has a mode) says which jobs it took
      const waiting = r.mode ? unclaimed : 0;
      const running = jobs - waiting;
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
      };
    });
  return { runners };
}

export default { describeCapacity, startCapacitySamples };
