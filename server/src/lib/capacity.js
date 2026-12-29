// Whether the runners keep up (Observability > Connections, GET /api/v2/system/capacity) : the
// jobs each runner and builder runs now out of its slots, and those that wait for one.
//
// The slots are what the runner said last (lib/topology.js). The jobs are counted in the database, so
// every controller node says the same. An AnsibleForms runner's job waits while no host is on it : the
// runner that takes a job writes its own there (runners/rteHub.js). Any other product (AWX, Jenkins ...)
// has a queue of its own, which it does not tell : its jobs all count as running.
//
// How they did by the hour is kept apart (lib/capacityHistory.js).
import mysql from "../models/db.model.js";
import { describeTopology } from "./topology.js";

/**
 * The jobs on each runner now.
 *
 * Returns:
 *   Promise<Map<string, object>>: runner name -> { jobs, unclaimed }, unclaimed those no host took yet.
 */
export async function openJobs() {
  const rows = await mysql.do(
    "SELECT runner, COUNT(*) AS jobs, SUM(host IS NULL) AS unclaimed FROM AnsibleForms.`jobs` WHERE status='running' AND runner IS NOT NULL GROUP BY runner",
    undefined,
    true
  );
  return new Map((rows || []).map((r) => [r.runner, { jobs: Number(r.jobs), unclaimed: Number(r.unclaimed) }]));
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

export default { describeCapacity };
