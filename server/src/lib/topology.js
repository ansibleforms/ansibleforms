// The controller nodes, the runners and the builders, and how each one is connected (Observability >
// Overview > Topology). What is in the database is read each time : the nodes, and the socket of an
// AnsibleForms runner or a builder. The others (AWX, Jenkins ..., a runner in database mode) are
// asked over the network, once a minute at most and never waited for : until one answered it is
// being checked, and the page reads again. What one answered is in the database (runner_checks), so
// every controller node says the same, and only one of them asks.
import crypto from "crypto";
import mysql from "../models/db.model.js";
import Runner from "../models/runner.model.js";
import { isSocketRunner } from "../runners/rteHub.js";
import { runnerKind } from "./jobTypes.js";
import { listNodes } from "./nodes.js";
import { ROLE, nodeId } from "./role.js";
import { appVersion } from "./version.js";
import helpers from "./common.js";
import { safeParse } from "./safejson.js";
import logger from "./logger.js";

// how long what a runner answered holds, and how long it has to answer
export const CHECK_MS = 60000;
export const ANSWER_MS = 10000;

/**
 * Checks a runner, its failure as a value.
 *
 * Args:
 *   runner (object): the runner, as it signs in.
 *
 * Returns:
 *   Promise<object>: { info } what it answered of its version and jobs, or { error } why it did not.
 */
async function ask(runner) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${ANSWER_MS / 1000} seconds`)), ANSWER_MS);
    timer.unref?.();
  });
  try {
    const { socketNode, version, olderRelease, capacity } = (await Promise.race([Runner.check(runner), late])) || {};
    return { info: { socketNode, version, olderRelease, capacity } };
  } catch (err) {
    return { error: helpers.getError(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The last answers of the runners asked over the network, whichever node asked.
 *
 * Returns:
 *   Promise<Map<number, object>>: runner id -> { key, stale, seenAt, result }, result null until its first
 *     answer.
 */
async function lastAnswers() {
  const rows = await mysql.do(
    "SELECT runner_id, check_key, result, seen_at, asked_at <= NOW() - INTERVAL ? SECOND AS stale FROM AnsibleForms.`runner_checks`",
    [CHECK_MS / 1000],
    true
  );
  return new Map((rows || []).map((r) => [
    r.runner_id,
    { key: r.check_key, seenAt: r.seen_at || null, stale: !!Number(r.stale), result: safeParse(r.result, null, `runner_checks.result ${r.runner_id}`) },
  ]));
}

/**
 * Asks a runner over the network and keeps its answer for every node.
 *
 * Args:
 *   runner (object): the runner.
 *   key (string): what it is asked with (keyOf).
 *
 * Returns:
 *   Promise<object>: { info } or { error }.
 */
async function askAndKeep(runner, key) {
  const result = await ask(runner);
  await mysql.do(
    `UPDATE AnsibleForms.\`runner_checks\` SET result=?${result.error ? "" : ", seen_at=NOW()"} WHERE runner_id=? AND check_key=?`,
    [JSON.stringify(result), runner.id, key],
    true
  ).catch((err) => logger.warning(`Topology : the answer of runner '${runner.name}' could not be kept: ${helpers.getError(err)}`));
  return result;
}

/**
 * Takes the turn to ask a runner : of the nodes that find its answer too old at once, one gets it.
 * The answer before stays until the new one, unless it was another address's.
 *
 * Args:
 *   runner (object): the runner.
 *   key (string): what it is asked with (keyOf).
 *   known (boolean): it was asked before.
 *   fresh (boolean): takes it whatever its age (the page's Refresh).
 *
 * Returns:
 *   Promise<boolean>: true when this node asks.
 */
async function takeTurn(runner, key, known, fresh) {
  const res = known
    ? await mysql.do(
        // result first : it compares the key before it changes
        "UPDATE AnsibleForms.`runner_checks` SET result=IF(check_key=?, result, NULL), check_key=?, asked_at=NOW() " +
        "WHERE runner_id=? AND (? OR check_key<>? OR asked_at <= NOW() - INTERVAL ? SECOND)",
        [key, key, runner.id, fresh ? 1 : 0, key, CHECK_MS / 1000],
        true
      )
    : await mysql.do(
        "INSERT IGNORE INTO AnsibleForms.`runner_checks` (runner_id, check_key, asked_at) VALUES (?, ?, NOW())",
        [runner.id, key],
        true
      );
  return (res?.affectedRows || 0) > 0;
}

/**
 * What a runner is asked with, as one value : changed, what it answered before says nothing.
 *
 * Args:
 *   runner (object): the runner.
 *
 * Returns:
 *   string: a SHA-256, in hex.
 */
const keyOf = (runner) =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify([runner.type, runner.uri, runner.credential, Number(runner.ignore_certs), runner.ca_bundle]))
    .digest("hex");

/**
 * What a runner asked over the network last answered ; asked again when that is too old, or its
 * address or credential changed.
 *
 * Args:
 *   runner (object): the runner.
 *   answers (Map): the last answers (lastAnswers).
 *   fresh (boolean): asks now, and waits for the answer (the page's Refresh).
 *
 * Returns:
 *   Promise<object|null>: { info } or { error }, null while its first answer is awaited.
 */
async function lastAnswer(runner, answers, fresh) {
  const key = keyOf(runner);
  const last = answers.get(runner.id);
  const same = last?.key === key;
  if (!fresh && same && !last.stale) return last.result;
  const mine = await takeTurn(runner, key, !!last, fresh);
  // Refresh : this node asks also when another one just began to
  if (fresh) return askAndKeep(runner, key);
  if (mine) askAndKeep(runner, key);
  return same ? last.result : null;
}

/**
 * How many jobs run now on each runner, from the jobs themselves.
 *
 * Returns:
 *   Promise<Map<string, number>>: runner name -> its running jobs.
 */
async function runningJobs() {
  const rows = await mysql.do(
    "SELECT runner, COUNT(*) AS running FROM AnsibleForms.`jobs` WHERE status='running' AND runner IS NOT NULL GROUP BY runner",
    undefined,
    true
  );
  return new Map((rows || []).map((r) => [r.runner, Number(r.running)]));
}

/**
 * A runner or a builder as the page shows it.
 *
 * Args:
 *   runner (object): the runner, as it signs in.
 *   jobs (Map): runner name -> its running jobs.
 *   answers (Map): the last answers of those without a socket (lastAnswers).
 *   fresh (boolean): asks one that has no socket again now.
 *
 * Returns:
 *   Promise<object>: { id, name, description, uri, kind, isDefault, mode, state, reason, node, version, older,
 *     running, maxJobs, lastSeen, enabled, managed } : state pending, off, checking,
 *     connected or down (reason says why) ; connection is that of one turned off too ; lastSeen when it last answered ; one waiting for approval also has what it said of itself (pendingInfo, its JSON) and since when (pendingSince).
 */
async function describeRunner(runner, jobs, answers, fresh) {
  const row = {
    id: runner.id,
    name: runner.name,
    description: runner.description || null,
    uri: runner.uri || null,
    kind: runnerKind(runner),
    isDefault: !!Number(runner.is_default),
    mode: ["rte", "builder"].includes(runner.type) ? runner.rte_mode || "database" : null,
    state: "pending",
    connection: null,
    reason: null,
    node: null,
    version: runner.server_version || null,
    older: false,
    running: jobs.get(runner.name) || 0,
    maxJobs: null,
    lastSeen: answers.get(runner.id)?.seenAt || null,
    enabled: runner.enabled === undefined || runner.enabled === null || !!Number(runner.enabled),
    managed: !!Number(runner.managed),
  };
  if (Number(runner.pending)) return { ...row, pendingInfo: runner.pending_info || null, pendingSince: runner.pending_since || null };
  const answer = isSocketRunner(runner) ? await ask(runner) : await lastAnswer(runner, answers, fresh);
  const connection = !answer ? "checking" : answer.error ? "down" : "connected";
  // turned off : no job goes to it, so whether it answers is no problem, only said (connection)
  const described = { ...row, state: row.enabled ? connection : "off", connection };
  if (connection === "checking") return described;
  if (connection === "down") return { ...described, reason: answer.error };
  const { info } = answer;
  return {
    ...described,
    node: info.socketNode || null,
    version: info.version || row.version,
    older: !!info.olderRelease,
    running: info.capacity?.running ?? row.running,
    maxJobs: Number(info.capacity?.maxJobs) || null,
  };
}

// first what waits for someone, then what is not connected, then the rest
const rank = (r) => ({ pending: 0, down: 1 })[r.state] ?? 2;

/**
 * The topology : the controller nodes alive now, the runners and the builders.
 *
 * Args:
 *   fresh (boolean|number): every runner asked again now, and waited for (the page's Refresh), or the one of
 *     this id (a dialog's Test connection).
 *
 * Returns:
 *   Promise<object>: { controllers: [{ id, role, version, startedAt, isWorker, self }], runners, builders } : each
 *     runner and builder as describeRunner gives it, those that need attention first, then by name.
 */
export async function describeTopology(fresh = false) {
  const [nodes, runners, jobs, answers] = await Promise.all([
    listNodes(),
    Runner.findAll(),
    runningJobs().catch((err) => {
      logger.warning(`Topology : the running jobs could not be counted: ${helpers.getError(err)}`);
      return new Map();
    }),
    lastAnswers(),
  ]);
  const controllers = nodes
    .filter((n) => n.alive && n.role !== "rte")
    .map(({ id, role, version, startedAt, isWorker, self }) => ({ id, role, version, startedAt, isWorker, self }))
    .sort((a, b) => a.id.localeCompare(b.id));
  // the one that answers is there, its first heartbeat written or not
  if (!controllers.some((n) => n.self)) {
    controllers.unshift({ id: nodeId, role: ROLE, version: appVersion, startedAt: null, isWorker: false, self: true });
  }
  // a runner deleted : its last answer too
  const ids = new Set(runners.map((r) => r.id));
  const gone = [...answers.keys()].filter((id) => !ids.has(id));
  if (gone.length) await mysql.do("DELETE FROM AnsibleForms.`runner_checks` WHERE runner_id IN (?)", [gone], true);
  const described = await Promise.all(runners.map((r) => describeRunner(r, jobs, answers, fresh === true || fresh === r.id)));
  described.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return {
    controllers,
    runners: described.filter((r) => r.kind !== "builder"),
    builders: described.filter((r) => r.kind === "builder"),
  };
}

/**
 * Whether each runner and builder is connected, for its history (lib/capacityHistory.js) : only the ones
 * with a socket are looked at, none is asked over the network.
 *
 * Returns:
 *   Promise<object[]>: { name, kind (runners or builders), claims (it says which jobs it took), enabled, down
 *     (null when not known, or turned off), maxJobs (null without a limit or when not known) }, those
 *     waiting for approval left out.
 *
 * Raises:
 *   Error: the database could not be read.
 */
export async function runnerStates() {
  const runners = (await Runner.findAll()).filter((r) => !Number(r.pending));
  return Promise.all(
    runners.map(async (r) => {
      const enabled = r.enabled === undefined || r.enabled === null || !!Number(r.enabled);
      const answer = isSocketRunner(r) ? await ask(r) : null;
      return {
        name: r.name,
        kind: runnerKind(r) === "builder" ? "builders" : "runners",
        claims: ["rte", "builder"].includes(r.type),
        enabled,
        down: answer && enabled ? !!answer.error : null,
        maxJobs: Number(answer?.info?.capacity?.maxJobs) || null,
      };
    })
  );
}

export default { describeTopology, runnerStates };
