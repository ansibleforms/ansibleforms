// The controller's side of the RTE sockets (RTE_MODE=outbound or inbound on the RTE) : one WebSocket
// per RTE, held by one controller node at a time (runner_leases). That node sends the RTE its jobs,
// writes what the RTE sends back - output, events, log, start, end - and acks it, sends the end
// notifications, and writes the RTE's heartbeat in `nodes` on its behalf, so the Status page,
// the Runners page and the worker's sweeps see a socket-mode RTE as they see any other.
//
//   outbound  the RTE dials /api/v2/rte/socket with its token (and, the first time, a join
//             token of Connections > Runners) ; the node that takes the call takes the lease
//   inbound   every node races for the lease of each inbound runner ; the winner dials the
//             runner's address (/rte/v1/socket) with its token and keeps the socket
//
// Any node may launch a job (runners/rte.js) : it writes the job as always, and the node holding
// the socket sends it - at once when it is the same node, else within two seconds (dispatch).
import WebSocket, { WebSocketServer } from "ws";
import express from "express";
import logger from "../lib/logger.js";
import mysql from "../models/db.model.js";
import Job from "../models/job.model.js";
import Runner, { PENDING_MAX } from "../models/runner.model.js";
import RunnerJoinToken from "../models/runnerJoinToken.model.js";
import Credential from "../models/credential.model.v2.js";
import appConfig from "../../config/app.config.js";
import { nodeId, NODE_DEAD_SECONDS } from "../lib/role.js";
import { appVersion } from "../lib/version.js";
import { safeParse } from "../lib/safejson.js";
import { safeEqual } from "../lib/safeEqual.js";
import { compileTrustProxy } from "../lib/trustProxy.js";
import { resolveJobSecrets, withPasswords, assertInjects } from "../lib/jobSecrets.js";
import { openPasswords } from "../lib/jobPasswords.js";
import { sealJobSecrets, openJobSecrets } from "../lib/sealedSecrets.js";
import JobEvent from "../models/jobEvent.model.js";
import { storeCheckpoints, loadCheckpoints, resumeRefusal } from "../lib/jobCheckpoints.js";
import { forgetJobSecrets } from "../lib/outputMask.js";
import { publish } from "../lib/liveEvents.js";
import { bundleOf, bundleByHash, releaseBundles, readChunks } from "../lib/jobFiles.js";
import { Session } from "../rte/socket/session.js";
import { RTE_SETTINGS, settingsOfRunner } from "../rte/socket/settings.js";
import dbJobIO from "../rte/jobio-db.js";
import { abandonJobs } from "../rte/abandon.js";
import { isIP } from "net";
import { createHash } from "crypto";
import { getHttpsAgent, failRteJob, abortWhileWaiting, sayWaitingForSlot, noteTaken } from "./common.js";
import {
  SOCKET_CONTRACT, SOCKET_MODES, APP_SOCKET_PATH, CLOSE, CHUNK_BYTES, FETCH_TIMEOUT_MS, MAX_PAYLOAD, RETRY_MS,
  queueMinutes, inboundUrl, fingerprint, parseCertBundle, certFingerprint,
} from "../rte/socket/protocol.js";
import { DialReport, describeDialFailure, failureLine, safeUrl, scrub, ago } from "../rte/socket/dialReport.js";
import { startLoops, stopLoops } from "../lib/hubLoops.js";
import { ENABLED } from "../lib/enabledRecords.js";
import { markJob } from "../lib/tracing.js";

// how long a lease lasts, renewed every 20 s while the socket is open
const LEASE_SECONDS = 60;
const RENEW_MS = 20000;
// How often the hub's loops run is each one's setting of seconds (lib/systemTasks.js HUB_LOOPS,
// their timers in lib/hubLoops.js) : the jobs waiting for a socket and the aborts looked for
// (runnerDispatch, RUNNER_DISPATCH_SECONDS, every 2 seconds by default), the inbound runners looked
// at, a lease to take, a socket to dial (runnerDial, RUNNER_DIAL_SECONDS, 10), and what this node
// keeps of jobs that ended elsewhere let go (runnerPrune, RUNNER_PRUNE_SECONDS, 60).
// how long an RTE has to say claimed or refused
const CLAIM_TIMEOUT_MS = 30000;
// how long after a hello the jobs that may still be handed over by the RTE's previous socket (on
// any node) are looked at again : that claim is answered or taken back by then
const LOST_CHECK_MS = CLAIM_TIMEOUT_MS + 15000;
// a session's answers of itemAllowed (and its refusals said once) kept at most : the oldest go
const ALLOWED_MAX = 500;

// runner name -> { session, runner, direction, hello, health, rteId, renew, heartbeat }
const sessions = new Map();
// jobs being handed over or waiting for a free slot : jobId -> { retryAt, firstWait, said }
const waiting = new Map();
// the claims an RTE has not answered yet : jobId -> { resolve, timer }
const claims = new Map();
// jobs being handed over now (sendJob) : kick and dispatch never hand one over twice at once
const sending = new Set();
// jobs whose cancel reached an RTE that had claimed them : jobId -> the session's entry it went
// on (a cancel sent while the job is still handed over is never marked : the RTE may not know
// the job yet, so dispatch sends it again once it claimed it ; the session closing forgets its
// marks, so the next session sends them again)
const cancelSent = new Map();
// jobs whose pause reached the RTE holding them : jobId -> the session's entry it went on (dispatch
// sends a resume once the pause is no longer wanted ; the session closing forgets its marks, and
// the next session's hello says which jobs its RTE holds paused)
const pauseSent = new Map();
// jobs whose output masks this process registered
const masked = new Set();
// each job's items, written one after the other : jobId -> Promise
const writing = new Map();
// the bundles being sent on each session : its entry -> Map of hash -> the send (sendFiles)
const filesSent = new WeakMap();
let started = false;
let wss = null;

// ─── leases ───────────────────────────────────────────────────────────────────

/**
 * Takes a runner's lease, whoever held it (outbound : the RTE dialed this node, its newest
 * socket wins).
 *
 * Args:
 *   name (string): the runner.
 *   direction (string): outbound or inbound.
 *   rteId (string): the RTE's node id.
 *
 * Returns:
 *   Promise<void>
 */
async function takeLease(name, direction, rteId) {
  await mysql.do(
    "INSERT INTO AnsibleForms.`runner_leases` (runner, node_id, expires_at, direction, rte_id) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND), ?, ?) " +
      "ON DUPLICATE KEY UPDATE node_id=VALUES(node_id), expires_at=VALUES(expires_at), direction=VALUES(direction), rte_id=VALUES(rte_id)",
    [name, nodeId, LEASE_SECONDS, direction, rteId || null]
  );
}

/**
 * Tries a runner's lease (inbound) : taken when free, expired, or this node's already.
 *
 * Args:
 *   name (string): the runner.
 *
 * Returns:
 *   Promise<boolean>: true when this node holds it now.
 */
async function tryLease(name) {
  // taken over when it expired (or renewed when it is ours) : one statement, so two nodes
  // racing for it cannot both get it. Only called while this node has no socket to it, so what
  // a socket wrote (its RTE, what it said) goes : a lease while dialing is not a connection
  const res = await mysql.do(
    "UPDATE AnsibleForms.`runner_leases` SET node_id=?, expires_at=DATE_ADD(NOW(), INTERVAL ? SECOND), direction='inbound', rte_id=NULL, info=NULL " +
      "WHERE runner=? AND (expires_at < NOW() OR node_id=?)",
    [nodeId, LEASE_SECONDS, name, nodeId]
  );
  // none yet : the first INSERT wins, the others are ignored
  if (!res?.affectedRows) {
    await mysql.do(
      "INSERT IGNORE INTO AnsibleForms.`runner_leases` (runner, node_id, expires_at, direction) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND), 'inbound')",
      [name, nodeId, LEASE_SECONDS]
    );
  }
  const rows = await mysql.do("SELECT node_id FROM AnsibleForms.`runner_leases` WHERE runner=?", [name]);
  return rows?.[0]?.node_id === nodeId;
}

/**
 * Sends an RTE the settings of its runner page (the RTE tab) : they win over the same variables
 * set on the RTE, which it keeps for the empty ones.
 *
 * Args:
 *   entry (object): the session's entry.
 */
function sendSettings(entry) {
  const settings = settingsOfRunner(entry.runner);
  entry.sentSettings = JSON.stringify(settings);
  entry.session.send({ t: "settings", settings });
}

/**
 * Where an RTE gets a job's files : its runner's setting, else what a variable on it sets
 * (RTE_FILES), else transfer.
 *
 * Args:
 *   entry (object): the session's entry.
 *
 * Returns:
 *   string: transfer or local.
 */
function filesMode(entry) {
  const said = entry.health || entry.hello || {};
  return settingsOfRunner(entry.runner).files || said.env?.files || "transfer";
}

/**
 * The session this node holds of a runner, whatever name the session still goes by : a runner
 * renamed keeps its id.
 *
 * Args:
 *   runner (object): the runner, as stored now ({ id, name }).
 *
 * Returns:
 *   object|undefined: the session's entry.
 */
function sessionOf(runner) {
  if (!runner) return undefined;
  return [...sessions.values()].find((e) => e.runner.id && e.runner.id === runner.id) || sessions.get(runner.name);
}

/**
 * Has a session go on under its runner's new name : its jobs and its lease go by that name
 * already (Runner.update).
 *
 * Args:
 *   entry (object): the session's entry.
 *   name (string): the runner's name now.
 *
 * Returns:
 *   boolean: false when a newer socket holds the new name (this one is closed).
 */
function followRename(entry, name) {
  const before = entry.runner.name;
  if (name === before) return true;
  const other = sessions.get(name);
  if (other && other !== entry) {
    // its RTE came back under the new name before this node saw the rename
    entry.session.close(CLOSE.REPLACED, "a newer socket of this runner took over");
    return false;
  }
  if (sessions.get(before) === entry) sessions.delete(before);
  entry.runner = { ...entry.runner, name };
  sessions.set(name, entry);
  logger.notice(`Runner '${before}' is named '${name}' now: its socket stays open`);
  return true;
}

/**
 * Sends the RTE of a runner its settings now, when this node holds its socket : the runner page
 * saved them (the other nodes send them at their next lease renewal).
 *
 * Args:
 *   runner (object): the runner, as stored now.
 */
export function pushSettings(runner) {
  const entry = sessionOf(runner);
  // renamed just now : its session goes on under the new name
  if (!entry || !followRename(entry, runner.name) || !entry.session.open || !entry.hello) return;
  // its settings' columns only : the rest of what the session holds stays as renewTick read it
  for (const s of RTE_SETTINGS) entry.runner[s.column] = runner[s.column] ?? null;
  sendSettings(entry);
}

/**
 * Why a runner cannot use its engine, as its health says it. An older runner says
 * nothing of it.
 *
 * Args:
 *   health (object): its last health message, if any.
 *
 * Returns:
 *   string|null: the reason, null when it can or does not say.
 */
function engineErrorOf(health) {
  const said = health?.engineError;
  return typeof said === "string" && said ? said.slice(0, 1000) : null;
}

/**
 * Renews a lease this node holds, with what the RTE last said.
 *
 * Args:
 *   entry (object): the session's entry.
 *
 * Returns:
 *   Promise<boolean>: false when another node holds it now.
 */
async function renewLease(entry) {
  const info = JSON.stringify({
    version: entry.hello?.version, contract: entry.hello?.contract, ansible: entry.hello?.ansible,
    mode: entry.hello?.mode, files: filesMode(entry), capacity: entry.health?.capacity || entry.hello?.capacity,
    running: entry.health?.running || entry.hello?.running || [], node: nodeId,
    settings: (entry.health || entry.hello)?.settings, env: (entry.health || entry.hello)?.env,
    // what it can do beyond the contract (the jobImage of the runner in Go), and the image it runs
    // a job in when the job names none
    capabilities: Array.isArray(entry.hello?.capabilities) ? entry.hello.capabilities : [], image: entry.hello?.image || null,
    // why it cannot run a job on its engine (Docker, Podman or Kubernetes), as its last health says
    engineError: engineErrorOf(entry.health),
  });
  const res = await mysql.do(
    "UPDATE AnsibleForms.`runner_leases` SET expires_at=DATE_ADD(NOW(), INTERVAL ? SECOND), rte_id=?, info=? WHERE runner=? AND node_id=?",
    [LEASE_SECONDS, entry.rteId || null, info, entry.runner.name, nodeId]
  );
  return (res?.affectedRows || 0) > 0;
}

/**
 * Lets a lease go (the socket closed), when this node still holds it.
 *
 * Args:
 *   name (string): the runner.
 *
 * Returns:
 *   Promise<void>
 */
async function releaseLease(name) {
  await mysql.do("DELETE FROM AnsibleForms.`runner_leases` WHERE runner=? AND node_id=?", [name, nodeId]).catch(() => {});
}

/**
 * A runner's socket, as any node sees it : who holds it, until when, and what the RTE said.
 *
 * Args:
 *   name (string): the runner.
 *
 * Returns:
 *   Promise<object|null>: { node_id, direction, rte_id, alive, info }, null when none.
 */
export async function socketState(name) {
  const rows = await mysql.do(
    "SELECT node_id, direction, rte_id, info, expires_at > NOW() AS alive FROM AnsibleForms.`runner_leases` WHERE runner=?",
    [name],
    true
  );
  if (!rows?.length) return null;
  return { ...rows[0], alive: !!rows[0].alive, info: safeParse(rows[0].info, null, `runner_leases.info ${name}`) };
}

// ─── the RTE's heartbeat, written for it ──────────────────────────────────────

/**
 * Writes a socket-mode RTE's row in `nodes`, as a database-mode RTE writes its own : the Status
 * page lists it, the Runners page shows it alive, and when it stops the worker ends its jobs.
 *
 * Args:
 *   entry (object): the session's entry.
 *
 * Returns:
 *   Promise<void>
 */
async function rteHeartbeat(entry) {
  // a runner waiting for approval runs nothing : no row of its own on the Status page yet
  if (!entry.rteId || isPending(entry)) return;
  const info = JSON.stringify({ mode: entry.hello?.mode, runner: entry.runner.name, socket: nodeId, capacity: entry.health?.capacity || entry.hello?.capacity });
  try {
    // step 1 : its row, renewed - only the row of an RTE : a controller or a worker node's row is
    // never written over, whatever id the RTE said it has
    const res = await mysql.tryDo(
      "UPDATE AnsibleForms.`nodes` SET version=?, last_seen=NOW(), is_worker=0, info=? WHERE id=? AND role='rte'",
      [entry.hello?.version || null, info, entry.rteId]
    );
    // step 2 : none yet : added ; a row of another role by that id stays as it is
    if (!res?.affectedRows) {
      await mysql.tryDo(
        "INSERT IGNORE INTO AnsibleForms.`nodes` (id, role, version, started_at, last_seen, is_worker, info) VALUES (?, 'rte', ?, NOW(), NOW(), 0, ?)",
        [entry.rteId, entry.hello?.version || null, info]
      );
    }
    // step 3 : when it was last connected, kept after its row is gone (the Topology page)
    await mysql.tryDo(
      "INSERT INTO AnsibleForms.`runner_checks` (runner_id, check_key, asked_at, seen_at) VALUES (?, '', NOW(), NOW()) ON DUPLICATE KEY UPDATE seen_at=NOW()",
      [entry.runner.id]
    );
  } catch (e) {
    logger.debug(`Runner heartbeat for ${entry.rteId}: ${e.message}`);
  }
}

// ─── a socket's life ──────────────────────────────────────────────────────────

/**
 * Whether a session's runner waits for an admin's approval : connected, but it gets no job, and
 * nothing it sends is stored.
 *
 * Args:
 *   entry (object): the session's entry.
 *
 * Returns:
 *   boolean
 */
function isPending(entry) {
  return !!Number(entry?.runner?.pending);
}

/**
 * Whether a session may run jobs : welcomed, open, and its runner approved.
 *
 * Args:
 *   entry (object): the session's entry.
 *
 * Returns:
 *   boolean
 */
function canRun(entry) {
  return !!(entry?.hello && entry.session.open && !isPending(entry));
}

/**
 * Why an RTE may not go by the id it said in its hello, if it may not : the id is what its jobs
 * are claimed with (jobs.host) and the name of its row in `nodes`, so one runner's RTE must not
 * take the id of a controller node, nor of another runner's RTE.
 *
 * Args:
 *   name (string): the runner the socket signed in as.
 *   rteId (string): the id its hello said.
 *
 * Returns:
 *   Promise<string|null>: why it is taken, null when it is free (or this runner's already).
 */
async function rteIdTaken(name, rteId) {
  // step 1 : a node by that id : a controller or a worker node, or a live RTE of another runner (a
  // database-mode RTE writes no runner in its row : taken while it lives)
  const nodes = await mysql.do(
    "SELECT role, info, last_seen > (NOW() - INTERVAL ? SECOND) AS alive FROM AnsibleForms.`nodes` WHERE id=?",
    [NODE_DEAD_SECONDS, rteId],
    true
  );
  const node = nodes?.[0];
  if (node && node.role !== "rte") return `it is the id of a node of role ${node.role}`;
  if (node && Number(node.alive) && safeParse(node.info, {}, `nodes.info ${rteId}`)?.runner !== name) return "a live runner of another runner goes by it";
  // step 2 : the socket of another approved runner's RTE, held now by any controller node (a runner
  // waiting for approval holds nothing : it cannot keep an id from its RTE)
  const leases = await mysql.do(
    "SELECT l.runner FROM AnsibleForms.`runner_leases` l JOIN AnsibleForms.`runners` r ON r.name = l.runner " +
      "WHERE l.rte_id=? AND l.runner<>? AND l.expires_at > NOW() AND COALESCE(r.pending, 0) = 0 LIMIT 1",
    [rteId, name],
    true
  );
  if (leases?.length) return `the runner of runner '${leases[0].runner}' goes by it`;
  return null;
}

/**
 * Takes an RTE's socket : waits for its hello, checks its contract and its id, welcomes it, and
 * from then on keeps its lease and its heartbeat, writes what it sends and sends it its jobs. A
 * runner waiting for approval gets its socket and its lease, nothing more.
 *
 * Args:
 *   session (Session): the socket.
 *   runner (object): its runner.
 *   direction (string): outbound or inbound.
 */
function adopt(session, runner, direction) {
  const name = runner.name;
  const previous = sessions.get(name);
  if (previous && previous.session !== session) previous.session.close(CLOSE.REPLACED, "a newer socket of this runner took over");
  // allowed : jobId -> Promise<boolean>, whether this RTE may write a job (itemAllowed) ;
  // refused : the jobs it was refused, said once in the log ; hashes : the job files sent to
  // it, the only ones it may fetch ; handed : the jobs claimed for it on this socket, which its
  // hello cannot name, kept until the jobs it lost were looked for (abandonLost), then null
  const entry = { session, runner, direction, hello: null, health: null, rteId: null, allowed: new Map(), refused: new Set(), hashes: new Set(), handed: new Set() };
  sessions.set(name, entry);
  // this socket is still the runner's, and open : after each wait, a closed or replaced one stops
  // (a rename moves the session to the new name : followRename)
  const current = () => sessions.get(entry.runner.name) === entry && session.open;

  const hello = setTimeout(() => {
    if (!entry.hello) session.close(CLOSE.PROTOCOL, "no hello");
  }, 15000);
  hello.unref?.();

  let helloSeen = false;
  session.on("m:hello", async (msg) => {
    // one hello per socket : a second one is ignored, never a second lease timer
    if (helloSeen) {
      logger.debug(`Runner '${name}': a second hello on the same socket, ignored`);
      return;
    }
    helloSeen = true;
    clearTimeout(hello);
    if (msg.contract !== SOCKET_CONTRACT) {
      logger.warning(`Runner '${name}' speaks contract ${msg.contract}, this app (${appVersion}) contract ${SOCKET_CONTRACT}: refused`);
      session.close(CLOSE.CONTRACT, `this app speaks contract ${SOCKET_CONTRACT}`);
      return;
    }
    // step 1 : its id, checked : never a controller node's, nor another runner's RTE's
    const rteId = String(msg.id || `rte-${name}`).slice(0, 250);
    let taken;
    try {
      taken = await rteIdTaken(entry.runner.name, rteId);
    } catch (e) {
      logger.error(`Runner '${name}': could not check its id: ${e.message}`);
      session.close(CLOSE.LEASE_LOST, "no lease");
      return;
    }
    if (!current()) return;
    if (taken) {
      logger.warning(`Runner '${name}' says it is '${rteId}', refused: ${taken}`);
      session.close(CLOSE.ID_TAKEN, `the id ${rteId} is taken: ${taken}`);
      return;
    }
    entry.hello = msg;
    entry.rteId = rteId;
    // step 2 : its lease
    try {
      await takeLease(entry.runner.name, direction, entry.rteId);
    } catch (e) {
      logger.error(`Runner '${name}': could not take its lease: ${e.message}`);
      session.close(CLOSE.LEASE_LOST, "no lease");
      return;
    }
    if (!current()) return;
    // step 3 : welcomed ; a runner waiting for approval : connected, but it gets no job until an
    // admin approves it
    session.send({ t: "welcome", node: nodeId, contract: SOCKET_CONTRACT, version: appVersion, pending: isPending(entry) });
    // its settings from its runner page, before any job
    sendSettings(entry);
    logger.notice(`Runner '${name}' (${entry.rteId}, ${msg.version}, ${direction}) connected`);
    await renewLease(entry).catch(() => {});
    if (!current()) return;
    await rteHeartbeat(entry);
    if (!current()) return;
    publish("runners");
    // step 4 : the jobs it came back without : abandoned (an approved runner's only : one
    // waiting for approval has no job) ; the ones in doubt looked at once more, later
    const lost = (last) => abandonLost(entry, msg, last).catch((e) => logger.error(`Runner '${name}': ${e.message}`));
    const inDoubt = isPending(entry) ? 0 : await lost(false);
    if (!current()) return;
    if (inDoubt) {
      entry.lostCheck = setTimeout(() => lost(true).then(() => (entry.handed = null)), LOST_CHECK_MS);
      entry.lostCheck.unref?.();
    } else {
      entry.handed = null;
    }
    // the jobs its RTE holds paused : resumed by dispatch once no longer wanted
    for (const id of Array.isArray(msg.paused) ? msg.paused : []) {
      if (Number.isInteger(Number(id))) pauseSent.set(Number(id), entry);
    }
    // step 5 : its lease and its heartbeat kept, every RENEW_MS
    clearInterval(entry.renew);
    entry.renew = setInterval(() => renewTick(entry).catch((e) => logger.debug(`Runner '${name}': ${e.message}`)), RENEW_MS);
    entry.renew.unref?.();
    // its jobs waiting already : sent now
    dispatch().catch(() => {});
  });
  session.on("m:health", (msg) => {
    const first = !entry.health;
    const shown = (health) => JSON.stringify([health?.settings ?? null, engineErrorOf(health)]);
    const before = shown(entry.health);
    entry.health = msg;
    // the runner page shows the settings it applied, and the connection test whether it can use its
    // engine, without waiting for the next lease renewal
    if (first || shown(msg) !== before) {
      renewLease(entry).then(() => publish("runners")).catch(() => {});
    }
  });
  // the answers of this socket's own claims only
  session.on("m:claimed", (msg) => settleClaim(msg.jobId, { claimed: true }, entry));
  session.on("m:refused", (msg) => settleClaim(msg.jobId, { claimed: false, error: msg.error, busy: !!msg.busy }, entry));
  session.on("m:item", (msg) => onItem(entry, msg));
  session.on("m:fetch", (msg) => onFetch(entry, msg));
  session.on("close", (code, reason) => {
    clearTimeout(hello);
    clearTimeout(entry.lostCheck);
    clearInterval(entry.renew);
    if (sessions.get(entry.runner.name) === entry) {
      sessions.delete(entry.runner.name);
      if (code !== CLOSE.LEASE_LOST && code !== CLOSE.REPLACED) releaseLease(entry.runner.name);
    }
    for (const [jobId, c] of claims) if (c.entry === entry) settleClaim(jobId, { claimed: false, error: "the socket closed", lost: true }, entry);
    // the cancels sent on this socket : sent again on the next one (the RTE that comes back
    // may be a new container, or may have missed them)
    forgetCancels(entry);
    for (const [jobId, sentOn] of pauseSent) if (sentOn === entry) pauseSent.delete(jobId);
    logger.warning(`Runner '${entry.runner.name}' disconnected (${code}${reason ? `: ${reason}` : ""})`);
    publish("runners");
  });
}

/**
 * A runner by its id, or null when it is gone.
 *
 * Args:
 *   id (number): the runner.
 *
 * Returns:
 *   Promise<object|null>: the runner.
 *
 * Raises:
 *   Error: it could not be read.
 */
async function runnerById(id) {
  try {
    return (await Runner.findById(id)) || null;
  } catch (e) {
    if (e?.status === 404) return null;
    throw e;
  }
}

/**
 * One renewal of a session : its runner read again (gone : the socket closes, approved : it
 * takes jobs from now on, renamed : the session goes on under its new name), its lease renewed
 * (another node holds it : the socket closes) and its heartbeat written.
 *
 * Args:
 *   entry (object): the session's entry.
 *
 * Returns:
 *   Promise<void>
 */
async function renewTick(entry) {
  let name = entry.runner.name;
  // step 1 : the runner, as stored now : rejected or deleted on any node, the socket closes ; the
  // RTE waits a long while before it dials again (rte-socket.js redialWait)
  let row;
  try {
    row = await Runner.findByName(name);
    // no longer the runner of this name : renamed (on any node), it is found by its id
    if (entry.runner.id && row?.id !== entry.runner.id) row = (await runnerById(entry.runner.id)) || row;
  } catch (e) {
    logger.debug(`Runner '${name}': reading its runner failed: ${e.message}`);
    row = entry.runner;
  }
  if (!row || row.type !== entry.runner.type) {
    logger.warning(`Runner '${name}': its runner is gone (rejected or deleted), closing its socket`);
    entry.session.close(CLOSE.UNAUTHORIZED, "this runner was removed under Connections > Runners");
    return;
  }
  if (!followRename(entry, row.name ?? name)) return;
  name = entry.runner.name;
  entry.runner = { ...entry.runner, ...row };
  // its settings changed on its runner page (on any node) : sent to it
  if (JSON.stringify(settingsOfRunner(entry.runner)) !== entry.sentSettings) sendSettings(entry);
  // step 2 : the lease
  try {
    if (!(await renewLease(entry))) {
      logger.warning(`Runner '${name}': another node holds its socket now, closing this one`);
      entry.session.close(CLOSE.LEASE_LOST, "lease taken by another node");
      return;
    }
  } catch (e) {
    logger.debug(`Runner '${name}': lease renewal failed: ${e.message}`);
  }
  // step 3 : the heartbeat
  await rteHeartbeat(entry);
}

/**
 * The jobs this RTE should be running and is not, nor has items for : it restarted without its
 * spool (a new container). They end as abandoned, as a database-mode RTE abandons its own.
 *
 * A job claimed for it on this socket is never one of them : its hello is older than that claim.
 * Nor is, at first, a running job whose process never said it started : the RTE's previous socket,
 * on this node or another, may be handing it over still, and takes its claim back when that fails.
 * Those are looked at again (last), once such a claim is settled.
 *
 * Args:
 *   entry (object): the session's entry.
 *   hello (object): its hello.
 *   last (boolean): true for the second look : the jobs in doubt end too.
 *
 * Returns:
 *   Promise<number>: how many jobs are in doubt, to look at again (0 on the last look).
 */
async function abandonLost(entry, hello, last = false) {
  // what it runs by its last health counts too : a run that reached it as it said hello
  const known = new Set([...(hello.running || []), ...(hello.spooled || []), ...(entry.health?.running || [])].map(Number));
  const name = entry.runner.name;
  // only the jobs of its own runner : never another runner's, whatever id the RTE said
  const rows = await mysql.do("SELECT id, status, pid FROM AnsibleForms.`jobs` WHERE status IN ('running','paused') AND host=? AND runner=?", [entry.rteId, name]);
  let inDoubt = 0;
  for (const { id, status, pid } of rows || []) {
    if (known.has(Number(id)) || entry.handed?.has(Number(id))) continue;
    if (!last && status === "running" && !pid) {
      inDoubt++;
      continue;
    }
    // its previous socket on this node hands it over still : that claim goes back by itself
    if (last && handingOver(Number(id))) continue;
    if (await abandonJobs({ id, host: entry.rteId, runner: name })) logger.warning(`Job ${id}: runner '${name}' came back without it: abandoned`);
    forgetJob(Number(id));
  }
  return inDoubt;
}

// ─── outbound : an RTE dials this node ────────────────────────────────────────

/**
 * Who an RTE that calls in is (its socket, outbound, or its one registration call, either mode) :
 * its runner, signed in with its own token ; or a new runner, added with a join token of
 * Connections > Runners. A join token only adds a runner, or gives a new token to one still
 * waiting for approval : an approved runner is never taken over with one (whoever holds a join
 * token could otherwise point an approved runner, and its jobs and secrets, at a host of their
 * own) ; its RTE signs in with its current token, or an admin changes the token. The runner
 * takes the mode the RTE runs in, and an inbound one the address the controller dials it on.
 *
 * A runner of 7.2 (database mode) moves to the socket the same way, at once and without an
 * approval : its own RTE, upgraded, signs in with the runner's token (compared in constant
 * time with the one of its credential, or its own). It stops being a registered row (node_id),
 * the move is logged and the Runners page told. Refused for a runner the config seed declares
 * in database mode (the seed says how to change it) and for one waiting for approval.
 *
 * An inbound RTE with an https address sends its certificate (cert, PEM) : it becomes the
 * ca_bundle of the runner's credential, ignore_certs off, and the controller dials it pinned to it
 * (getHttpsAgent, pin). A runner signed in with its own token takes a new certificate the same
 * way (the RTE's certificate was renewed) ; with a join token, or asking to join, the first one.
 *
 * Args:
 *   headers (object): the request's headers : Authorization (its RTE_TOKEN), X-AF-RTE-Name,
 *     X-AF-RTE-Id, X-AF-RTE-Join (a join token), X-AF-RTE-Url (its address).
 *   opts (object): { mode : outbound (default) or inbound, url : its address, over the header,
 *     cert : an inbound RTE's certificate (PEM), ip : the caller's address }.
 *
 * Returns:
 *   Promise<object>: { runner } when let in, { error, status } when not.
 */
export async function authenticate(headers, opts = {}) {
  const mode = opts.mode === "inbound" ? "inbound" : "outbound";
  const token = String(headers.authorization || "").replace(/^Bearer\s+/i, "");
  const name = String(headers["x-af-rte-name"] || "").trim();
  const join = String(headers["x-af-rte-join"] || "").trim();
  const url = String(opts.url || headers["x-af-rte-url"] || "").trim();
  // what dials : a runner, or a builder (ansibleforms/builder : it builds the EE images, runs no
  // playbook), which joins the same way and is kept as a runner of type builder, outbound only
  const kind = String(headers["x-af-peer-kind"] || "").trim() === "builder" ? "builder" : "rte";
  if (kind === "builder" && mode !== "outbound") return { status: 400, error: "a builder dials the controller (outbound): it is never dialed" };
  if (token.length < 16) return { status: 401, error: "the runner's token (RTE_TOKEN) is missing or shorter than 16 characters" };
  if (!name || !/^[A-Za-z0-9_.:@-]{1,250}$/.test(name)) return { status: 400, error: "the runner's name (RTE_NAME) is missing or not a valid runner name" };
  if (mode === "inbound" && !/^https?:\/\//i.test(url)) return { status: 400, error: "an inbound runner registers with its address (RTE_URL), which the controller dials" };
  // an inbound RTE's certificate : only with an https address, certificates only
  let cert = null;
  if (opts.cert) {
    if (mode !== "inbound" || !/^https:\/\//i.test(url)) return { status: 400, error: "a certificate (cert) is sent only by an inbound runner with an https address (RTE_URL)" };
    try {
      cert = parseCertBundle(opts.cert).pem;
    } catch (e) {
      return { status: 400, error: `the runner's certificate (cert) is not one: ${e.message}` };
    }
  }
  // what the runner becomes : its mode, and an inbound one's address
  const fields = mode === "inbound" ? { rte_mode: "inbound", uri: url } : { rte_mode: "outbound", ...(url ? { uri: url } : {}) };
  const runner = await Runner.findByName(name);
  if (runner && runner.type !== kind) {
    return { status: 409, error: `'${name}' is a ${runner.type} runner, not ${kind === "builder" ? "a builder" : "an AnsibleForms runner"}` };
  }
  if (runner && safeEqual(token, runner.token)) {
    const moved = runner.rte_mode !== fields.rte_mode || (mode === "inbound" && runner.uri !== url);
    // a runner of 7.2 (database mode, the mode of a runner with none) whose RTE now talks over
    // the socket : the same RTE upgraded (the installer's upgrade of a 7.2 Runner), proven by
    // the runner's own token - never a join token, which never reaches this branch
    const fromDatabase = SOCKET_MODES.includes(fields.rte_mode) && !SOCKET_MODES.includes(runner.rte_mode);
    // a certificate other than the one pinned : the RTE's certificate was renewed
    let repinned = !!cert && samePem(runner.ca_bundle) !== cert;
    // a seeded runner keeps the mode its seed declares : the seed is changed first, then the
    // RTE ; one the seed already declares in this mode is not moved, so it gets here unrefused
    if (moved && runner.managed && fromDatabase) {
      return { status: 409, error: `runner '${name}' is managed by the config seed in database mode: set rte_mode: ${mode} for it in the seed (and its credential${mode === "inbound" ? " with the address the controller dials, RTE_URL" : ""}), then restart this runner` };
    }
    if (moved && runner.managed) return { status: 409, error: `runner '${name}' is managed by the config seed: its mode and address are set there` };
    // a database-mode runner is always approved (pending ones only ever came over the socket) :
    // one that is not would be moved out of an admin's sight
    if (fromDatabase && Number(runner.pending)) {
      return { status: 409, error: `runner '${name}' waits for approval: an admin approves it under Connections > Runners first` };
    }
    // where an inbound one's address and certificate are kept : its credential when it names an
    // rte one (storeToken), else the runner itself
    const viaCredential = mode === "inbound" && !!runner.credential;
    const cred = viaCredential ? await Credential.findByName(runner.credential).catch(() => null) : null;
    const credManaged = !!(cred && cred.credential_type === "rte" && cred.managed);
    // a hand-made runner naming a credential of the config seed : the seed sets the address and
    // the bundle there, the RTE never does (storeToken would refuse it on every registration)
    if (moved && credManaged) return { status: 409, error: `the credential '${runner.credential}' of runner '${name}' is managed by the config seed: the runner's address is set there` };
    if (repinned && credManaged) {
      logger.warning(`Runner '${name}': its credential '${runner.credential}' is managed by the config seed: the certificate its runner sent (fingerprint ${certFingerprint(cert)}) is not stored, set its ca_bundle there`);
      repinned = false;
    }
    // a bundle an admin set by hand is theirs : the RTE's certificate never replaces it
    if (repinned && !runner.managed) {
      const stored = viaCredential && cred?.credential_type === "rte" ? cred : runner;
      if (!rteMayPin(stored.ca_bundle, stored.rte_cert_sha256)) {
        logger.warning(`Runner '${name}': its ca_bundle was set by hand: the certificate its runner sent (fingerprint ${certFingerprint(cert)}) is not stored. Empty the ca_bundle to have the runner's certificate pinned again`);
        repinned = false;
      }
    }
    if (repinned && runner.managed) {
      logger.warning(`Runner '${name}' is managed by the config seed: the certificate its runner sent (fingerprint ${certFingerprint(cert)}) is not stored, set its ca_bundle there`);
    } else if (moved || repinned) {
      const pin = repinned ? { ca_bundle: cert, ignore_certs: 0, rte_cert_sha256: bundleDigest(cert) } : {};
      // a runner its 7.2 RTE registered itself (node_id) is no longer that RTE's row once it
      // talks over the socket : the worker's sweep (Runner.removeUnresponsive) would remove it
      // as soon as the old container's heartbeat stops, and the new RTE goes by another id
      const registered = fromDatabase && runner.node_id ? { node_id: null } : {};
      // an inbound one's address and certificate : its credential's when it names one
      if (viaCredential) {
        // step 1 : the token, the address and the certificate in its rte credential ; one of
        // another type (an api credential of before 7.3) gets an rte one beside it, named here
        const stored = await storeToken(name, token, url, runner.credential, repinned ? cert : null);
        const named = stored.name !== runner.credential ? { credential: stored.name } : {};
        // step 2 : the runner itself, when its mode, its credential or its registration changed
        if (moved || named.credential) await updateHeld("runners", runner, { rte_mode: "inbound", uri: "", ...named, ...registered });
      } else {
        await updateHeld("runners", runner, { ...fields, ...pin, ...registered });
      }
      if (moved && fromDatabase) {
        logger.notice(`Runner '${name}' moved from database mode to ${mode}${mode === "inbound" ? ` at ${url}` : ""}: its runner signed in with the runner's own token`);
      } else if (moved) {
        logger.notice(`Runner '${name}' is ${mode} now${mode === "inbound" ? ` at ${url}` : ""}`);
      }
      if (repinned) logger.notice(`Runner '${name}': the controller dials it pinned to its new certificate (fingerprint ${certFingerprint(cert)})`);
      // the Runners page shows the new mode (and address) at once, whichever way it came in
      publish("runners");
      return { runner: { ...runner, ...fields, ...registered, ...(repinned ? { ca_bundle: cert, ignore_certs: 0 } : {}) } };
    }
    return { runner: { ...runner, ...fields, ...(repinned && !runner.managed ? { ca_bundle: cert, ignore_certs: 0 } : {}) } };
  }
  if (!join) {
    if (runner) return { status: 401, error: `the token of runner '${name}' is not the one stored for its runner: check its RTE_TOKEN` };
    return askToJoin({ name, token, mode, url, fields, headers, ip: opts.ip, cert, kind });
  }
  // a seeded runner first : refused before the join token is used, which would cost it a use
  if (runner?.managed) return { status: 409, error: `runner '${name}' is managed by the config seed: its token is set there` };
  // an approved runner : its own token only, never a join token (refused before the join token
  // is used, too)
  if (runner && !Number(runner.pending)) {
    logger.warning(`Runner '${name}': a join token was offered for the approved runner of that name with another token: refused`);
    return {
      status: 409,
      error: `runner '${name}' exists and is approved: a join token cannot give it a new token. Use its current RTE_TOKEN, or have an admin change the token in its credential (or remove the runner) under Connections`,
    };
  }
  const used = await RunnerJoinToken.use(join);
  if (!used) return { status: 401, error: "the join token (RTE_JOIN_TOKEN) is unknown, revoked, expired or used up" };
  // the token goes in a credential of type rte, as every runner signs in (Connections >
  // Credentials) : the runner names it, and an inbound one's address is the credential's
  const { name: credential, pinned } = await storeToken(name, token, mode === "inbound" ? url : "", runner?.credential, cert);
  if (pinned) logger.notice(`Runner '${name}': the controller dials it pinned to its certificate (fingerprint ${certFingerprint(cert)})`);
  if (runner) {
    // a runner still waiting for approval (an approved one was refused above) : a new token,
    // still waiting for an admin
    await updateHeld("runners", runner, { credential, token: null, rte_mode: fields.rte_mode, ...(mode === "inbound" ? { uri: "" } : {}) });
    logger.notice(`Runner '${name}', waiting for approval, got a new token (credential '${credential}') through the join token '${used.name}'`);
  } else {
    await Runner.create({ name, type: kind, uri: "", credential, rte_mode: fields.rte_mode, description: `Joined with the join token '${used.name}'` }, { fromRte: true });
    logger.notice(`Runner '${name}' (${mode}) added through the join token '${used.name}', signing in with the credential '${credential}'`);
  }
  return { runner: await Runner.findByName(name) };
}

// the requests to join, one after the other (askToJoin)
let joinQueue = Promise.resolve();

/**
 * An RTE nobody knows asks to join : it becomes a runner waiting for an admin's approval,
 * turned off, its token kept in a credential of its own, with what it said of itself (its host,
 * its address, its mode, its version, the fingerprint of its token) for the admin to recognise
 * it. Its socket is taken (outbound) but no job goes to it, and nobody dials it (inbound),
 * until it is approved. At most PENDING_MAX wait at once.
 *
 * Args:
 *   req (object): { name, token, mode, url, fields, headers, ip, cert }.
 *
 * Returns:
 *   Promise<object>: { runner, pending: true }, or { status, error } when refused.
 */
function askToJoin(req) {
  // one at a time on this node : two RTEs asking at once cannot both pass the count of the ones
  // waiting (between the nodes the overshoot is one per node at most)
  const turn = joinQueue.then(() => addPending(req));
  joinQueue = turn.catch(() => {});
  return turn;
}

/**
 * Adds a runner waiting for approval, when fewer than PENDING_MAX wait (askToJoin, one at a
 * time).
 *
 * Args:
 *   req (object): { name, token, mode, url, fields, headers, ip, cert }.
 *
 * Returns:
 *   Promise<object>: { runner, pending: true }, or { status, error } when refused.
 */
async function addPending({ name, token, mode, url, fields, headers, ip, cert = null, kind = "rte" }) {
  // asked twice at once (the socket and the registration call) : the first one added it
  const already = await Runner.findByName(name);
  if (already) {
    if (already.type === kind && safeEqual(token, already.token)) return { runner: already, pending: !!Number(already.pending) };
    return { status: 401, error: `the token of runner '${name}' is not the one stored for its runner: check its RTE_TOKEN` };
  }
  if ((await Runner.countPending()) >= PENDING_MAX) {
    return { status: 429, error: `${PENDING_MAX} runners already wait for approval under Connections > Runners: approve or reject them first` };
  }
  const info = {
    host: String(headers["x-af-rte-host"] || "").slice(0, 250) || null,
    id: String(headers["x-af-rte-id"] || "").slice(0, 250) || null,
    version: String(headers["x-af-rte-version"] || "").slice(0, 50) || null,
    // an IPv4 address as people write it, not as the IPv6 socket shows it (::ffff:10.0.0.5)
    ip: ip ? String(ip).replace(/^::ffff:/, "").slice(0, 100) : null,
    mode,
    url: mode === "inbound" ? url : null,
    fingerprint: fingerprint(token),
    // the certificate the controller will dial it pinned to (an inbound RTE over https), as the token's
    cert_fingerprint: cert ? certFingerprint(cert) : null,
  };
  const { name: credential } = await storeToken(name, token, mode === "inbound" ? url : "", null, cert);
  await Runner.create({
    name, type: kind, uri: "", credential, rte_mode: fields.rte_mode, enabled: 0,
    pending: 1, pending_since: new Date(), pending_info: JSON.stringify(info),
    description: `Asked to join from ${info.host || info.ip || "an unknown host"}`,
  }, { fromRte: true });
  logger.notice(`Runner '${name}' (${mode}, fingerprint ${info.fingerprint}${cert ? `, certificate ${info.cert_fingerprint}` : ""}) asked to join from ${info.ip || "?"}: approve it under Connections > Runners`);
  publish("runners");
  return { runner: await Runner.findByName(name), pending: true };
}

/**
 * A PEM bundle as parseCertBundle writes it, to compare a stored one with a new one ; null when
 * it holds no certificate.
 *
 * Args:
 *   pem (string|null): the stored bundle.
 *
 * Returns:
 *   string|null
 */
function samePem(pem) {
  try {
    return pem ? parseCertBundle(pem).pem : null;
  } catch {
    return null;
  }
}

// ─── a runner or a credential a repository holds ──────────────────────────────

/**
 * Writes what an RTE changes of its runner or of its runner's credential (its mode, its address,
 * its certificate) as the RTE hub writes it, and - one a repository holds - into its file too
 * (lib/repoObjects : appUpdated, under the repository's write claim), so the repository's next
 * pull does not undo it. The file is written in the background : a registration never waits for
 * a pull or a push of that repository ; a failure is said in the server log.
 *
 * Args:
 *   key (string): the type, runners or credentials.
 *   row (object): the runner or the credential, as read (its id, its repository).
 *   data (object): the fields to write.
 *
 * Returns:
 *   Promise<void>
 */
async function updateHeld(key, row, data) {
  const Model = key === "runners" ? Runner : Credential;
  // as stored, before the change : what its file is compared with
  const before = row?.repository ? await (key === "runners" ? Runner.findStoredById(row.id) : Credential.findById(row.id)).catch(() => null) : null;
  await Model.update(data, row.id, { fromRte: true });
  if (!before) return;
  import("../lib/repoObjects/index.js")
    .then(({ default: RepoObjects }) => RepoObjects.holding([], () => RepoObjects.appUpdated(key, before, row.id), before))
    .catch((e) => logger.warning(`The file of ${key === "runners" ? "runner" : "credential"} '${row.name}' in repository '${before.repository}' does not follow its runner yet: ${e.message || e}`));
}

/**
 * Keeps an RTE's token in a credential of type rte : the one its runner names already, else a
 * new one named after the runner (<runner>-rte, a number added when that name is taken). An
 * inbound RTE's certificate, when it sent one, goes with it : the credential's ca_bundle, its
 * ignore_certs off, so the controller dials it pinned to that certificate.
 *
 * Args:
 *   runnerName (string): the runner.
 *   token (string): its RTE_TOKEN.
 *   url (string): the address the controller dials it on (inbound), "" for none (outbound).
 *   current (string|null): the credential the runner names already.
 *   cert (string|null): its certificate (PEM, parseCertBundle), null to keep what is stored.
 *
 * Returns:
 *   Promise<object>: { name : the credential's name, pinned : true when the certificate was
 *     stored (false when none was sent, or the credential's ca_bundle was set by hand) }.
 *
 * Raises:
 *   Error: the runner's credential is managed by the config seed.
 */
async function storeToken(runnerName, token, url, current, cert = null) {
  if (current) {
    const cred = await Credential.findByName(current).catch(() => null);
    if (cred && cred.credential_type === "rte") {
      if (cred.managed) throw new Error(`the credential '${current}' of runner '${runnerName}' is managed by the config seed`);
      // a bundle an admin set by hand stays : the RTE's certificate is not stored
      let pinned = !!cert;
      if (cert && !rteMayPin(cred.ca_bundle, cred.rte_cert_sha256)) {
        logger.warning(`Runner '${runnerName}': the ca_bundle of its credential '${current}' was set by hand: the certificate its runner sent (fingerprint ${certFingerprint(cert)}) is not stored`);
        pinned = false;
      }
      const pin = pinned ? { ca_bundle: cert, ignore_certs: 0, rte_cert_sha256: bundleDigest(cert) } : {};
      await updateHeld("credentials", cred, { password: token, url: url || null, ...pin });
      return { name: current, pinned };
    }
  }
  let name = `${runnerName}-rte`.slice(0, 240);
  for (let i = 2; await Credential.findByName(name).catch(() => null); i++) name = `${runnerName}-rte-${i}`.slice(0, 250);
  await Credential.create({
    name,
    credential_type: "rte",
    password: token,
    url: url || null,
    ...(cert ? { ca_bundle: cert, ignore_certs: 0, rte_cert_sha256: bundleDigest(cert) } : {}),
    description: `The token of the runner '${runnerName}' (its RTE_TOKEN), stored when it joined`,
  }, { fromRte: true });
  return { name, pinned: !!cert };
}

// ─── who set a ca_bundle : the RTE or an admin ────────────────────────────────
//
// The rule : an RTE's certificate is stored as a ca_bundle only when that ca_bundle is empty,
// or is still exactly the bundle the hub stored there before. Each time the hub stores one it
// writes the bundle's SHA-256 in the rte_cert_sha256 column of the credential (or runner) it
// went to ; the API and the config seed never write that column, and clear it when they change
// the ca_bundle (Credential.guardRtePin, Runner.update). A stored bundle whose digest is not
// that column's was set, or changed, by an admin, and the RTE never overwrites it (an admin who
// wants the RTE's certificate pinned again empties the ca_bundle). Every doubt keeps the
// admin's bundle : the worst case is a warning in the log and a socket that fails until an
// admin empties the bundle, never a trust swapped behind an admin's back.

/**
 * The SHA-256 of a PEM bundle as parseCertBundle writes it (so the same certificates give the
 * same digest whatever surrounds them) ; null when it holds no certificate.
 *
 * Args:
 *   pem (string|null): the bundle.
 *
 * Returns:
 *   string|null: 64 lowercase hexadecimal digits.
 */
function bundleDigest(pem) {
  const normal = samePem(pem);
  return normal ? createHash("sha256").update(normal).digest("hex") : null;
}

/**
 * Whether an RTE's certificate may be stored over a ca_bundle (the rule above) : the bundle is
 * empty, or it is still the one the hub stored last.
 *
 * Args:
 *   bundle (string|null): the ca_bundle as stored.
 *   pinnedDigest (string|null): the row's rte_cert_sha256, the digest of the bundle the hub
 *     stored ; null when it stored none, or someone else changed the bundle since.
 *
 * Returns:
 *   boolean
 */
function rteMayPin(bundle, pinnedDigest) {
  if (!String(bundle || "").trim()) return true;
  return !!pinnedDigest && pinnedDigest === bundleDigest(bundle);
}

/**
 * An RTE's one registration call (POST /api/v2/rte/register) : before an inbound RTE listens, so
 * the controller knows its address and dials it ; an outbound one registers when it dials anyway. No
 * user signs in : the RTE's token, or a join token, is the proof.
 *
 * Args:
 *   req (Request): { headers as authenticate(), body: { mode, url, cert : an inbound RTE's
 *     certificate (PEM) when its address is https } }.
 *   res (Response): 200 { runner, mode } ; else the status and why.
 *
 * Returns:
 *   Promise<void>
 */
export async function registerHandler(req, res) {
  try {
    const out = await authenticate(req.headers, { mode: req.body?.mode, url: req.body?.url, cert: req.body?.cert, ip: req.ip });
    if (!out.runner) {
      logger.warning(`Refused a runner registration from ${req.ip}: ${out.error}`);
      return res.status(out.status).json({ error: out.error });
    }
    publish("runners");
    return res.json({ runner: out.runner.name, mode: out.runner.rte_mode, uri: out.runner.uri || null, pending: !!Number(out.runner.pending) });
  } catch (e) {
    logger.error(`Runner registration: ${e.message}`);
    return res.status(500).json({ error: e.message });
  }
}

// the upgrades to the RTE socket, per address : address -> { since, count } (upgradeAllowed)
const upgrades = new Map();
const UPGRADE_WINDOW_MS = 60 * 1000;

// a scratch express app carrying TRUST_PROXY as 'trust proxy', compiled again when the value
// changes (the settings page applies it without a restart) : { raw, app } (clientAddress)
let trustApp = { raw: undefined, app: null };

/**
 * The client's address of an upgrade request, as express answers req.ip for every other request
 * of this app : the TCP peer, unless TRUST_PROXY names the reverse proxies allowed to report the
 * client in X-Forwarded-For (lib/trustProxy.js). An upgrade never reaches express, so the same
 * 'trust proxy' value is compiled on a scratch app and its req.ip getter asked : the same code,
 * the same answer, and a header a client writes itself is never believed unless TRUST_PROXY
 * says so.
 *
 * Args:
 *   req (IncomingMessage): the upgrade request (headers, socket).
 *
 * Returns:
 *   string: the client's address ("?" when the socket has none any more).
 */
export function clientAddress(req) {
  // step 1 : the scratch app, compiled again when TRUST_PROXY changed ; an invalid value trusts
  // nothing, as applyTrustProxy falls back to
  const raw = process.env.TRUST_PROXY;
  if (!trustApp.app || trustApp.raw !== raw) {
    let value;
    try {
      value = compileTrustProxy(raw);
    } catch {
      value = false;
    }
    const app = express();
    app.set("trust proxy", value);
    trustApp = { raw, app };
  }
  // step 2 : express's own req.ip, on a request made of this one's headers and socket
  const view = Object.create(express.request, {
    app: { value: trustApp.app },
    headers: { value: req.headers || {} },
    socket: { value: req.socket },
    connection: { value: req.socket },
  });
  try {
    return view.ip || req.socket?.remoteAddress || "?";
  } catch {
    return req.socket?.remoteAddress || "?";
  }
}

/**
 * Whether an address may try the RTE socket now : the ceiling of the registration call
 * (AUTH_RATE_LIMIT a minute, lib/authRateLimit.js, 0 turns it off), counted per address on this
 * node, so a flood of upgrades stops before any token or database is looked at. Each try counts
 * at once (a burst of tries in flight is stopped too) ; one that was let in is taken back
 * (upgradeSucceeded), so an RTE that reconnects often never locks itself out.
 *
 * Args:
 *   ip (string): the caller's address (clientAddress, as express sees req.ip).
 *   now (number): the time, in ms (the tests set it).
 *
 * Returns:
 *   boolean: false when the address went over the ceiling this minute.
 */
export function upgradeAllowed(ip, now = Date.now()) {
  const limit = appConfig.authRateLimit;
  if (!limit) return true;
  // step 1 : the windows that ended are forgotten, now and then (a scan of the map, not per call)
  if (upgrades.size > 1000) for (const [k, w] of upgrades) if (now - w.since >= UPGRADE_WINDOW_MS) upgrades.delete(k);
  // step 2 : this address's window : a new one when its last ended
  const key = String(ip || "?");
  let w = upgrades.get(key);
  if (!w || now - w.since >= UPGRADE_WINDOW_MS) {
    w = { since: now, count: 0 };
    upgrades.set(key, w);
  }
  w.count++;
  return w.count <= limit;
}

/**
 * Takes back the try of an upgrade that was let in : only the refused ones count against an
 * address's ceiling.
 *
 * Args:
 *   ip (string): the caller's address, as upgradeAllowed() was asked with.
 */
export function upgradeSucceeded(ip) {
  const w = upgrades.get(String(ip || "?"));
  if (w && w.count > 0) w.count--;
}

/**
 * The upgrade of an HTTP request to the RTE socket (outbound RTEs) : authenticated, then taken.
 * Other upgrades are left for whoever else listens. Too many from one address : 429.
 *
 * Args:
 *   req (IncomingMessage): the request.
 *   socket (Socket): its socket.
 *   head (Buffer): the first bytes.
 *
 * Returns:
 *   boolean: true when the request was the RTE socket's (handled here).
 */
export function handleUpgrade(req, socket, head) {
  const pathname = new URL(req.url, "http://x").pathname;
  if (pathname !== `${appConfig.baseUrl || ""}${APP_SOCKET_PATH}`) return false;
  // the client's address as express sees req.ip (TRUST_PROXY), so the registration call's limiter
  // and this one count the same address ; never a forwarded header nobody said to trust
  const ip = clientAddress(req);
  if (!upgradeAllowed(ip)) {
    const body = JSON.stringify({ error: "Too many requests, slow down" });
    socket.write(`HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    socket.destroy();
    return true;
  }
  authenticate(req.headers, { ip })
    .then((res) => {
      if (!res.runner) {
        logger.warning(`Refused a runner socket from ${ip}: ${res.error}`);
        const body = JSON.stringify({ error: res.error });
        socket.write(`HTTP/1.1 ${res.status} Refused\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
        socket.destroy();
        return;
      }
      // let in : this try does not count against the address
      upgradeSucceeded(ip);
      wss.handleUpgrade(req, socket, head, (ws) => adopt(new Session(ws, `rte '${res.runner.name}'`), res.runner, "outbound"));
    })
    .catch((e) => {
      logger.error(`Runner socket: ${e.message}`);
      socket.write("HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n");
      socket.destroy();
    });
  return true;
}

// ─── inbound : this node dials the RTE ────────────────────────────────────────

const dialing = new Set();
// the inbound runners whose plain http address was said in the log (once per runner and process)
const plainWarned = new Set();
// how often the log says that an inbound RTE could not be dialed : one report per runner, so a
// runner that stays unreachable warns at most every few minutes, not every round (runnerDial)
const dialReports = new Map();

/**
 * The dial report of an inbound runner (rte/socket/dialReport.js), made on first use.
 *
 * Args:
 *   name (string): the runner.
 *
 * Returns:
 *   DialReport
 */
function dialReportOf(name) {
  if (!dialReports.has(name)) dialReports.set(name, new DialReport());
  return dialReports.get(name);
}

/**
 * Whether a host name is this machine : localhost, 127.0.0.0/8 or ::1. A token sent to it in
 * clear never leaves the host.
 *
 * Args:
 *   host (string): the URL's hostname (an IPv6 address in brackets, as URL writes it).
 *
 * Returns:
 *   boolean
 */
export function isLoopback(host) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (isIP(h) === 4) return h.startsWith("127.");
  if (isIP(h) === 6) return h === "::1" || /^::ffff:127\./.test(h);
  return false;
}

/**
 * Says once per runner that the controller dials an inbound RTE over plain http on another host : its
 * token (Authorization: Bearer, which also seals the job's secrets) crosses the network in
 * clear. HTTPS=1 on the RTE and an https RTE_URL pin its certificate instead.
 *
 * Args:
 *   name (string): the runner.
 *   uri (string): its address.
 */
function warnPlain(name, uri) {
  let url;
  try {
    url = new URL(uri);
  } catch {
    return;
  }
  if (url.protocol !== "http:" || isLoopback(url.hostname) || plainWarned.has(name)) return;
  plainWarned.add(name);
  logger.warning(`[SECURITY] Runner '${name}': the controller dials its runner over plain http (${url.origin}): its token crosses the network in clear. Run the runner with HTTPS=1 and an https RTE_URL, so the controller pins its certificate`);
}

/**
 * Looks at the inbound runners : takes the lease of each one free or expired, and dials the
 * ones it holds without a socket.
 *
 * Returns:
 *   Promise<void>
 */
async function dialInbound() {
  // not one waiting for approval : nobody dials an RTE an admin has not approved
  const rows = await mysql.do("SELECT id, name FROM AnsibleForms.`runners` WHERE type='rte' AND rte_mode='inbound' AND COALESCE(pending, 0) = 0", [], true);
  for (const { id, name } of rows || []) {
    // (a runner renamed on another node : its socket is open here under the name it had)
    if (sessionOf({ id, name }) || dialing.has(name)) continue;
    if (!(await tryLease(name).catch(() => false))) continue;
    const runner = await Runner.findByName(name);
    if (!runner?.uri) continue;
    dialing.add(name);
    warnPlain(name, runner.uri);
    let url;
    try {
      url = inboundUrl(runner.uri);
    } catch (e) {
      dialing.delete(name);
      // an address that is not one stays so until an admin fixes it : said as a failed dial,
      // so not every round
      const line = failureLine(dialReportOf(name), { cause: "address", text: `its address is not one (${e.message})` }, `Runner '${name}': cannot dial it at ${scrub(runner.uri, [runner.token])}`);
      if (line) logger.error(line);
      continue;
    }
    // the address as the log shows it (no credentials), and the token it never shows
    const shown = safeUrl(url);
    const secrets = [runner.token];
    // why the dial failed (an error, or the refusal and its body), and whether it opened at all
    let failure = null;
    let refusedStatus = null;
    let opened = false;
    const ws = new WebSocket(url, {
      headers: { Authorization: `Bearer ${runner.token || ""}`, "X-AF-Node": nodeId },
      maxPayload: MAX_PAYLOAD,
      handshakeTimeout: 10000,
      // pinned : the certificate the RTE sent when it registered (its credential's ca_bundle)
      agent: url.startsWith("wss:") ? getHttpsAgent(runner, { pin: true }) : undefined,
    });
    ws.on("open", () => {
      opened = true;
      dialing.delete(name);
      // back after failures : said once, at the default level
      const back = dialReportOf(name).connected();
      if (back) logger.notice(`Runner '${name}': reached its runner at ${shown} again, after ${back.failures} failed dial(s) in ${ago(Date.now() - back.since)}`);
      adopt(new Session(ws, `rte '${name}'`), runner, "inbound");
    });
    ws.on("unexpected-response", (req, res) => {
      refusedStatus = res.statusCode;
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        failure = { status: res.statusCode, body: body.slice(0, 2000) };
        // listening to this event takes the abort of the handshake over from ws : without it no
        // close comes, and the runner stays in `dialing` for good (never dialed again)
        ws.terminate();
      });
      res.on("error", () => ws.terminate());
    });
    ws.on("error", (e) => {
      dialing.delete(name);
      // the first error is the cause ; what follows it (the abort after a refusal) is not
      if (!failure && !refusedStatus) failure = { error: e };
      logger.debug(`Runner '${name}': dialing ${shown}: ${scrub(e.message, secrets)}`);
    });
    ws.on("close", (code) => {
      dialing.delete(name);
      if (opened) return;
      // the dial itself failed : why, at warning, the first time and on a change of cause, then
      // at most every few minutes while the same cause lasts
      const why = describeDialFailure(failure || { status: refusedStatus, code }, { side: "rte", url, secrets });
      const line = failureLine(dialReportOf(name), why, `Runner '${name}': cannot reach it at ${shown}`);
      if (line) logger.warning(line);
    });
  }
}

// ─── jobs to the RTEs ─────────────────────────────────────────────────────────

/**
 * An RTE said claimed or refused (or the socket closed meanwhile).
 *
 * Args:
 *   jobId (number): the job.
 *   result (object): { claimed, error, busy, lost }.
 *   entry (object): the session that answers, when one does : only the session the job was
 *     sent on settles its claim, never another RTE's.
 */
function settleClaim(jobId, result, entry = null) {
  const c = claims.get(Number(jobId));
  if (!c || (entry && c.entry !== entry)) return;
  clearTimeout(c.timer);
  claims.delete(Number(jobId));
  c.resolve(result);
}

/**
 * What a job's run message carries : everything a database-mode RTE read itself.
 *
 * Args:
 *   jobId (number): the job.
 *   entry (object): the session's entry.
 *
 * Returns:
 *   Promise<object>: the message.
 */
export async function runMessage(jobId, entry) {
  const rows = await mysql.do("SELECT form, extravars, credentials, resumable FROM AnsibleForms.`jobs` WHERE id=?", [jobId]);
  if (!rows?.length) throw new Error(`job ${jobId} does not exist`);
  const extravars = safeParse(rows[0].extravars, {}, `job.extravars id=${jobId}`);
  const creds = safeParse(rows[0].credentials, {}, `job.credentials id=${jobId}`);
  const secrets = await resolveJobSecrets(extravars, creds);
  // its custom credentials' variables and files : only a runner that says it makes them
  assertInjects(secrets, entry.hello?.capabilities, entry.runner.name);
  // the job's password fields, encrypted in its extravars : opened here, sent with the secrets
  const opened = openPasswords(extravars);
  // the image it runs in, for a runner that runs each job in a container of its own, with the
  // registry login it is pulled with (sealed with the rest)
  const image = await jobImageOf(jobId, extravars, entry);
  if (image?.registry) secrets.registry = image.registry;
  // the output is masked here, where it is stored : the credentials, the ansible and vault
  // passwords, and the form's password fields
  await registerMask(jobId, rows[0].form, opened, secrets);
  // the playbooks of the repository the controller takes them from (the one added first), the inventories
  // of each by name
  const { default: Repository } = await import("../models/repository.model.js");
  // a form naming its repository (playbookRepository) : that repository, run from its root
  const playbookRepository = typeof extravars?.__playbookRepository__ === "string" ? extravars.__playbookRepository__ : "";
  const playbookRepo = playbookRepository || (await Repository.playbooksRepositories())[0]?.name || null;
  const repos = await mysql.do(`SELECT name FROM AnsibleForms.\`repositories\` WHERE use_for_inventories AND ${ENABLED} ORDER BY name`);
  const inventoryRepos = (repos || []).map((r) => r.name);
  // the folder each of them reads as its root, for an RTE with files of its own (its own clones,
  // which it reads as the controller does) ; none : the whole repository
  const { default: Repo } = await import("../models/repo.model.js");
  const folders = Object.fromEntries([playbookRepo, ...inventoryRepos].filter((n) => n && Repo.pathOf(n)).map((n) => [n, Repo.pathOf(n)]));
  const msg = {
    t: "run",
    jobId,
    contract: SOCKET_CONTRACT,
    sealed: sealJobSecrets(withPasswords(secrets, opened.passwords), entry.runner.token, jobId),
    job: { form: rows[0].form, extravars, lastOrder: await Job.lastOrder(jobId) },
    paths: { playbookRepo, inventoryRepos, ...(Object.keys(folders).length ? { folders } : {}), ...(playbookRepository ? { playbookRoot: true } : {}) },
    ...(image ? { image: image.ref } : {}),
  };
  // a resumable playbook that ran before (its process is gone, Job.resume) : its checkpoints, sealed
  // for this RTE, which starts it again at its first unfinished task with them
  if (Number(rows[0].resumable)) {
    const kept = await loadCheckpoints(jobId);
    if (kept.progress && !resumeRefusal(kept.progress)) {
      msg.resume = sealJobSecrets(
        { startAt: kept.progress.restart ? "" : kept.progress.next || "", failed: kept.progress.failed || [], facts: kept.facts, vars: kept.vars, eventOrder: await JobEvent.lastOrder(jobId) },
        entry.runner.token,
        jobId
      );
    }
  }
  // an RTE without files of its own : the folders, packed, by their hashes
  if (filesMode(entry) === "transfer") {
    msg.files = await jobFileHashes(jobId, inventoryRepos, playbookRepository);
    // the only files this RTE may fetch : the ones of the jobs sent to it
    if (msg.files.playbooks?.hash) entry.hashes.add(msg.files.playbooks.hash);
    for (const inv of msg.files.inventories) entry.hashes.add(inv.hash);
  }
  return msg;
}

/**
 * The image a job runs in, on a runner that runs each job in a container of its own (the
 * jobImage capability of its hello) : the one the form names (executionEnvironment), else the
 * runner's default image (its rte_default_image, set on its runner page) ; none : the runner's RTE_IMAGE. Kept on the job.
 * A form that names one for a runner without the capability is refused : it would run in the
 * runner's own image without a word.
 *
 * Args:
 *   jobId (number): the job.
 *   extravars (object): its extravars (__executionEnvironment__).
 *   entry (object): the session's entry.
 *
 * Returns:
 *   Promise<object|null>: { ref, registry: { url, user, password } | null } ; null : none sent.
 *
 * Raises:
 *   Error: the form names an image that may not run, or one its runner cannot honor.
 */
export async function jobImageOf(jobId, extravars, entry) {
  const named = typeof extravars?.__executionEnvironment__ === "string" ? extravars.__executionEnvironment__.trim() : "";
  // the runner in Go says jobImage in its hello (lib/jobImages.js JOB_IMAGE_CAPABILITY)
  const capable = Array.isArray(entry.hello?.capabilities) && entry.hello.capabilities.includes("jobImage");
  // a runner that runs every job in its own image, for a job that names none : nothing to do
  if (!named && !capable) return null;
  const { resolveJobImage, allowedImages } = await import("../lib/jobImages.js");
  let found = null;
  if (named) {
    if (!capable) {
      throw new Error(`the form runs it in the execution environment '${named}', and runner '${entry.runner.name}' runs every job in its own image: run it on an AnsibleForms runner written in Go`);
    }
    found = await resolveJobImage(named);
  } else if (capable && entry.runner.rte_default_image) {
    // the runner's default, set on its runner page (never the New runner wizard's rte_image, which
    // only says what its own container runs) : the registry of the image of that reference, when
    // it is one listed
    const ref = String(entry.runner.rte_default_image).trim();
    found = (await allowedImages().catch(() => [])).find((i) => i.image === ref) || { image: ref, registry: "" };
  }
  const ref = found?.image || (capable ? entry.hello?.image || null : null);
  if (ref) await mysql.do("UPDATE AnsibleForms.`jobs` SET image=? WHERE id=?", [ref, jobId]);
  if (!found) return null;
  // the registry it was pushed to (lib/jobImages.js : its last build's), its login resolved
  const registry = found.registry ? await registryLoginOf(found.registry) : null;
  return { ref: found.image, registry };
}

/**
 * What a build's run message carries (a builder's job, lib/eeBuilds.js) : what to build and where
 * to push it, with the registry's login and the signing key sealed for the builder, as a
 * playbook's credentials are for a runner.
 *
 * Args:
 *   jobId (number): the build's job.
 *   entry (object): the builder's session entry.
 *
 * Returns:
 *   Promise<object>: the message.
 */
async function buildMessage(jobId, entry) {
  const rows = await mysql.do("SELECT extravars FROM AnsibleForms.`jobs` WHERE id=?", [jobId]);
  if (!rows?.length) throw new Error(`job ${jobId} does not exist`);
  const build = safeParse(rows[0].extravars, {}, `job.extravars id=${jobId}`).__build__;
  if (!build?.files?.Dockerfile || !build.ref) throw new Error("the job is no RTE build");
  const secrets = await buildSecrets(build);
  if (build.signing && !secrets.signing?.key) throw new Error(`the signing key credential '${build.signing}' has no private key`);
  await registerBuildMask(jobId, secrets);
  return {
    t: "run",
    jobId,
    contract: SOCKET_CONTRACT,
    sealed: sealJobSecrets(secrets, entry.runner.token, jobId),
    job: { lastOrder: await Job.lastOrder(jobId) },
    // tlsVerify : the registry's TLS check (Connections > Registries), off for a self-signed
    // certificate : the builder then pushes and signs without checking it
    build: { image: build.image, files: build.files, ref: build.ref, arch: build.arch || build.image?.arch || "all", sbom: !!build.sbom, sign: !!secrets.signing, tlsVerify: await registryTlsCheckOf(build.registry) },
  };
}

/**
 * Whether a registry's certificate is checked : its TLS check (Connections > Registries) ; a
 * build naming none is checked.
 *
 * Args:
 *   name (string): the registry's name ; none : checked.
 *
 * Returns:
 *   Promise<boolean>: false when its TLS check is off.
 *
 * Raises:
 *   BadRequestError: no registry of that name.
 */
export async function registryTlsCheckOf(name) {
  if (!name) return true;
  const { default: Registry } = await import("../models/registry.model.js");
  return !!(await Registry.loginOf(name)).tls_verify;
}

/**
 * The login a builder pushes with and a runner pulls with, from a registry of Connections >
 * Registries by its name (models/registry.model.js loginOf) : its address, and its credential's
 * user and password. A registry without a credential is used anonymously : null, no login.
 *
 * Args:
 *   name (string): the registry's name.
 *
 * Returns:
 *   Promise<object|null>: { url, user, password } ; null for an anonymous one.
 *
 * Raises:
 *   BadRequestError: no registry of that name.
 */
export async function registryLoginOf(name) {
  const { default: Registry } = await import("../models/registry.model.js");
  const login = await Registry.loginOf(name);
  if (!login.user && !login.password) return null;
  return { url: login.url || "", user: login.user || "", password: login.password || "" };
}

/**
 * A build's secrets : its registry's login (its credential's, none for a registry used
 * anonymously) and its signing key, resolved from their credentials.
 *
 * Args:
 *   build (object): the build (the job's __build__).
 *
 * Returns:
 *   Promise<object>: { registry: { url, user, password } | null, signing: { key, password } | null }.
 */
async function buildSecrets(build) {
  const registry = build.registry ? await registryLoginOf(build.registry) : null;
  const signing = build.signing ? await Credential.resolveCredential(build.signing) : null;
  return {
    registry,
    signing: signing?.private_key ? { key: signing.private_key, password: signing.private_key_passphrase || "" } : null,
  };
}

/**
 * Registers what a build's output must not show : the registry's password, the key and its
 * password.
 *
 * Args:
 *   jobId (number): the build's job.
 *   secrets (object): its secrets (buildSecrets).
 *
 * Returns:
 *   Promise<void>
 */
async function registerBuildMask(jobId, secrets) {
  const extra = [secrets.registry?.password, secrets.signing?.key, secrets.signing?.password].filter((v) => typeof v === "string" && v);
  await Job.registerOutputSecrets(jobId, { form: null, extravars: {}, credentials: {}, extra });
  masked.add(jobId);
}

/**
 * The hashes of a job's files : the playbooks folder and the inventories, as this app sees them.
 * A job whose form names its repository (playbookRepository) gets that repository's root ; none
 * when it is not a repository used for playbooks (the RTE then says so). Their bundles are kept
 * for the job until it ends (forgetJob).
 *
 * Args:
 *   jobId (number): the job.
 *   inventoryRepos (string[]): the repositories used for inventories.
 *   playbookRepository (string): the form's playbookRepository, if any.
 *
 * Returns:
 *   Promise<object>: { playbooks: { hash }, inventories: [{ repository, hash }] }.
 */
async function jobFileHashes(jobId, inventoryRepos, playbookRepository = "") {
  const { default: Repository } = await import("../models/repository.model.js");
  const { default: Repo } = await import("../models/repo.model.js");
  const { default: ansibleConfig } = await import("../../config/ansible.config.js");
  const playbooksRoot = playbookRepository
    ? await Repository.playbookRepositoryRoot(playbookRepository).catch(() => null)
    : (await Repository.getAnsiblePath()) || ansibleConfig.path;
  // sent again (its RTE was busy) : the bundles of the time before are no longer its
  releaseBundles(jobId);
  const playbooks = playbooksRoot ? await bundleOf(playbooksRoot, jobId) : null;
  const inventories = [];
  const local = await bundleOf(appConfig.inventoryPath, jobId);
  if (local) inventories.push({ repository: null, hash: local.hash });
  for (const name of inventoryRepos) {
    const b = await bundleOf(Repo.folderOf(name), jobId);
    if (b) inventories.push({ repository: name, hash: b.hash });
  }
  return { playbooks: playbooks ? { hash: playbooks.hash } : null, inventories };
}

/**
 * Registers what a job's output must not show, in this process (once per job).
 *
 * Args:
 *   jobId (number): the job.
 *   form (string): its form.
 *   opened (object): its extravars, their password fields opened (openPasswords).
 *   secrets (object): its resolved secrets ({ credentials, ansible, vault }).
 *
 * Returns:
 *   Promise<void>
 */
async function registerMask(jobId, form, opened, secrets) {
  // and an SSH login's private key and its passphrase (each line of the key masked too)
  const extra = [secrets?.ansible?.password, secrets?.ansible?.privateKey, secrets?.ansible?.passphrase, secrets?.vault?.password, secrets?.registry?.password].filter((v) => typeof v === "string" && v);
  await Job.registerOutputSecrets(jobId, { form, extravars: opened.extravars, credentials: secrets?.credentials || {}, extra: [...extra, ...opened.secrets] });
  masked.add(jobId);
}

/**
 * The masks of a job whose items reach a node that did not send it (it took the socket over
 * after the sender went) : resolved again from the job, before anything is stored.
 *
 * Args:
 *   jobId (number): the job.
 *
 * Returns:
 *   Promise<void>
 */
async function ensureMask(jobId) {
  if (masked.has(jobId)) return;
  const rows = await mysql.do("SELECT form, extravars, credentials FROM AnsibleForms.`jobs` WHERE id=?", [jobId]);
  if (!rows?.length) return;
  const extravars = safeParse(rows[0].extravars, {}, `job.extravars id=${jobId}`);
  // a build's : its registry's and its key's
  if (extravars.__build__) {
    await registerBuildMask(jobId, await buildSecrets(extravars.__build__).catch(() => ({})));
    return;
  }
  const secrets = await resolveJobSecrets(extravars, safeParse(rows[0].credentials, {}, `job.credentials id=${jobId}`), { lenient: true }).catch(() => ({}));
  // lenient : an error here would close the runner's socket, which sends the item again, for ever
  await registerMask(jobId, rows[0].form, openPasswords(extravars, { lenient: true }), secrets);
}

/**
 * Whether a job is being handed over on this node now : claimed in the database, but the RTE
 * has not said claimed yet, so it may not know the job (a cancel sent now could be ignored).
 *
 * Args:
 *   jobId (number): the job.
 *
 * Returns:
 *   boolean
 */
function handingOver(jobId) {
  return sending.has(jobId) || claims.has(jobId);
}

/**
 * Forgets the cancels sent on a session (it closed) : the next session sends them again.
 *
 * Args:
 *   entry (object): the session's entry.
 */
function forgetCancels(entry) {
  for (const [jobId, sentOn] of cancelSent) if (sentOn === entry) cancelSent.delete(jobId);
}

/**
 * Forgets what this node keeps of a job that ended here (failed, abandoned, ended) : its wait,
 * its cancel sent, its output masks, the bundles of its files.
 *
 * Args:
 *   jobId (number): the job.
 */
function forgetJob(jobId) {
  waiting.delete(jobId);
  cancelSent.delete(jobId);
  pauseSent.delete(jobId);
  forgetJobSecrets(jobId);
  masked.delete(jobId);
  releaseBundles(jobId);
}

/**
 * Lets go of what this node keeps of the jobs that ended anywhere : its masks and the job's
 * secrets, its cancel sent, its wait, and the sessions' answers of itemAllowed. A job usually
 * ends on the node holding its socket (its end item, forgetJob), but a node that sent a job and
 * lost the socket, or registered its masks for an item, never sees that end : every round of runnerPrune
 * the jobs it keeps something of are looked up, and the ones no longer running are forgotten.
 * The jobs being handed over or written now are left alone.
 *
 * Returns:
 *   Promise<number>: how many jobs were forgotten.
 */
async function pruneEnded() {
  // step 1 : every job this node keeps something of
  const ids = new Set([...masked, ...cancelSent.keys(), ...waiting.keys(), ...pauseSent.keys()]);
  for (const e of sessions.values()) {
    for (const id of e.allowed.keys()) ids.add(id);
    for (const id of e.refused) ids.add(id);
  }
  // step 2 : the ones in hand now stay (their end, or their claim, comes through here)
  for (const id of [...sending, ...claims.keys(), ...writing.keys()]) ids.delete(id);
  if (!ids.size) return 0;
  // step 3 : the ones still running, looked up in slices (never one huge IN list)
  const list = [...ids];
  const running = new Set();
  for (let i = 0; i < list.length; i += 500) {
    // a paused playbook still runs on its RTE : what is kept of it stays
    const rows = await mysql.do("SELECT id FROM AnsibleForms.`jobs` WHERE id IN (?) AND status IN ('running','paused')", [list.slice(i, i + 500)], true);
    for (const r of rows || []) running.add(Number(r.id));
  }
  // step 4 : the others forgotten, here and on every session
  let forgotten = 0;
  for (const id of list) {
    if (running.has(id) || sending.has(id) || claims.has(id) || writing.has(id)) continue;
    forgetJob(id);
    for (const e of sessions.values()) {
      e.allowed.delete(id);
      e.refused.delete(id);
    }
    forgotten++;
  }
  return forgotten;
}

/**
 * Fails a job that cannot run (refused, or waited too long), when it still runs
 * (runners/common.js), and forgets it.
 *
 * Args:
 *   jobId (number): the job.
 *   message (string): why.
 *
 * Returns:
 *   Promise<void>
 */
async function failJob(jobId, message) {
  await failRteJob(jobId, message);
  forgetJob(jobId);
}

/**
 * Hands one job to an RTE : claimed in the database first (jobs.host, so no second node sends
 * it), then sent. Busy : it waits and is sent again ; refused : it fails.
 *
 * Args:
 *   jobId (number): the job.
 *   entry (object): the session's entry.
 *
 * Returns:
 *   Promise<void>
 */
async function sendJob(jobId, entry) {
  // handed over already (kick and dispatch both found it) : one hand-over at a time
  if (sending.has(jobId)) return;
  sending.add(jobId);
  try {
    await handOver(jobId, entry);
  } finally {
    sending.delete(jobId);
  }
}

/**
 * One hand-over of a job to an RTE (sendJob, never twice at once for a job).
 *
 * Args:
 *   jobId (number): the job.
 *   entry (object): the session's entry.
 *
 * Returns:
 *   Promise<void>
 */
async function handOver(jobId, entry) {
  const name = entry.runner.name;
  const wait = waiting.get(jobId) || { firstWait: Date.now(), retryAt: 0, said: false };
  waiting.set(jobId, wait);
  if (Date.now() < wait.retryAt) return;
  const busy = async (why) => {
    wait.retryAt = Date.now() + RETRY_MS;
    if (queueMinutes() && Date.now() - wait.firstWait > queueMinutes() * 60000) {
      await failJob(jobId, `the runner '${name}' stayed busy for ${queueMinutes()} minutes (RTE_QUEUE_MINUTES)`);
      return;
    }
    if (!wait.said) {
      wait.said = true;
      await sayWaitingForSlot(jobId, name, why);
    }
  };
  // a full RTE (its last health) : not sent, it waits ; the setting named as the RTE knows it,
  // a builder's own (BUILDER_MAX_JOBS) or a runner's (RTE_MAX_JOBS)
  const cap = entry.health?.capacity || entry.hello?.capacity;
  if (cap && cap.free === 0) {
    const setting = entry.runner.type === "builder" ? "BUILDER_MAX_JOBS" : "RTE_MAX_JOBS";
    return busy(`it runs ${cap.running} jobs already (${setting})`);
  }
  // noted before the claim is written : abandonLost may read it at once
  entry.handed?.add(Number(jobId));
  const claim = await mysql.do("UPDATE AnsibleForms.`jobs` SET host=? WHERE id=? AND status='running' AND host IS NULL", [entry.rteId, jobId]);
  if (!claim?.affectedRows) {
    entry.handed?.delete(Number(jobId));
    // claimed elsewhere, or ended : its wait goes - its own, never one another hand-over set since
    if (waiting.get(jobId) === wait) waiting.delete(jobId);
    return;
  }
  let msg;
  try {
    // a builder is handed a build, a runner a playbook
    msg = entry.runner.type === "builder" ? await buildMessage(jobId, entry) : await runMessage(jobId, entry);
  } catch (e) {
    await failJob(jobId, `could not prepare the job for the runner: ${e.message}`);
    return;
  }
  const answer = new Promise((resolve) => {
    const timer = setTimeout(() => settleClaim(jobId, { claimed: false, error: "no answer", lost: true }), CLAIM_TIMEOUT_MS);
    timer.unref?.();
    claims.set(jobId, { resolve, timer, runner: name, entry });
  });
  if (!entry.session.send(msg)) settleClaim(jobId, { claimed: false, error: "the socket is closed", lost: true });
  const res = await answer;
  if (res.claimed) {
    if (waiting.get(jobId) === wait) waiting.delete(jobId);
    logger.notice(`Job ${jobId}: runner '${name}' took it`);
    await noteTaken(jobId);
    await markJob(jobId, "started");
    return;
  }
  // not taken : the claim goes back, so it can be sent again (this node or the next holder)
  await mysql.do("UPDATE AnsibleForms.`jobs` SET host=NULL WHERE id=? AND host=? AND status='running'", [jobId, entry.rteId]);
  if (res.busy || res.lost) return busy(res.error || "busy");
  await failJob(jobId, `the runner '${name}' did not take the job: ${res.error}`);
}

/**
 * The jobs waiting for the sockets this node holds, sent ; the aborts asked, passed on ; the
 * jobs aborted while they waited, ended.
 *
 * Returns:
 *   Promise<void>
 */
async function dispatch() {
  if (!sessions.size) return;
  // not a runner waiting for approval : it gets no job, and no cancel of another RTE's job
  const ready = [...sessions.values()].filter(canRun);
  if (!ready.length) return;
  const byName = new Map(ready.map((e) => [e.runner.name, e]));
  const rows = await mysql.do(
    "SELECT id, runner, abort_requested FROM AnsibleForms.`jobs` WHERE status='running' AND job_type IN ('ansible','build') AND host IS NULL AND runner IN (?)",
    [[...byName.keys()]],
    true
  );
  for (const r of rows || []) {
    if (r.abort_requested) {
      await abortWhileWaiting(r.id);
      waiting.delete(r.id);
      continue;
    }
    if (claims.has(r.id)) continue;
    sendJob(r.id, byName.get(r.runner)).catch((e) => logger.error(`Job ${r.id}: handing it to runner '${r.runner}' failed: ${e.message}`));
  }
  const ids = ready.map((e) => e.rteId).filter(Boolean);
  if (!ids.length) return;
  // a job's cancel goes to the RTE that holds it, of its own runner
  const aborts = await mysql.do(
    "SELECT id, host, runner FROM AnsibleForms.`jobs` WHERE status IN ('running','paused') AND abort_requested=1 AND host IN (?) AND runner IN (?)",
    [ids, [...byName.keys()]],
    true
  );
  for (const a of aborts || []) {
    if (cancelSent.has(a.id)) continue;
    // still handed over : the RTE may not know the job yet and would drop the cancel ; sent at
    // the next round, once it said claimed
    if (handingOver(a.id)) continue;
    const entry = ready.find((e) => e.rteId === a.host && e.runner.name === a.runner);
    if (entry?.session.send({ t: "cancel", jobId: a.id })) cancelSent.set(a.id, entry);
  }
  await syncPauses(ready, ids, byName);
}

/**
 * The pauses of the jobs on the RTEs this node holds, as the database wants them : a pause asked
 * or reached is sent to the RTE that holds the job (once per session) ; one no longer wanted (a
 * resume on any node, the job ended) is taken back. A pause asked on this node went at once
 * (pause) ; this catches the ones asked on other nodes, and a socket that came back.
 *
 * Args:
 *   ready (object[]): the sessions that may run jobs.
 *   ids (string[]): their RTEs' ids.
 *   byName (Map): runner name -> its session.
 *
 * Returns:
 *   Promise<void>
 */
async function syncPauses(ready, ids, byName) {
  const rows = await mysql.do(
    "SELECT id, host, runner, paused_by FROM AnsibleForms.`jobs` WHERE (status='paused' OR (status='running' AND pause_requested=1)) " +
      "AND job_type='ansible' AND host IN (?) AND runner IN (?)",
    [ids, [...byName.keys()]],
    true
  );
  const wanted = new Set();
  for (const p of rows || []) {
    const id = Number(p.id);
    wanted.add(id);
    const entry = ready.find((e) => e.rteId === p.host && e.runner.name === p.runner);
    if (!entry || pauseSent.get(id) === entry) continue;
    if (entry.session.send({ t: "pause", jobId: id, paused: true, by: p.paused_by || "" })) pauseSent.set(id, entry);
  }
  // no longer wanted : the RTE lets it go on (one of another node's sessions is that node's)
  for (const [id, entry] of pauseSent) {
    if (wanted.has(id) || !ready.includes(entry)) continue;
    entry.session.send({ t: "pause", jobId: id, paused: false });
    pauseSent.delete(id);
  }
}

/**
 * A job launched on this node for a socket-mode runner : sent at once when this node holds the
 * runner's socket (else the holder sends it at its next round of runnerDispatch).
 *
 * Args:
 *   id (number|string): the job.
 *   runner (object): its runner.
 */
export function kick(id, runner) {
  // an approved job comes with its id as the request's path had it, a text : the runner's answer is
  // looked up by number, and would never be found
  const jobId = Number(id);
  const entry = sessions.get(runner.name);
  if (canRun(entry) && !claims.has(jobId)) {
    sendJob(jobId, entry).catch((e) => logger.error(`Job ${jobId}: handing it to runner '${runner.name}' failed: ${e.message}`));
  }
}

/**
 * Holds a job's playbook before its next task, or lets it go on, when this node holds its RTE's
 * socket (else the holder hears it from the database within a dispatch pass, RUNNER_DISPATCH_SECONDS).
 *
 * Args:
 *   jobId (number): the job.
 *   runner (object): its runner.
 *   paused (boolean): true to hold it, false to let it go on.
 *   by (string): who asked the pause, or resumes it.
 *
 * Returns:
 *   boolean: true when it was sent from here.
 */
export function pause(jobId, runner, paused, by = "") {
  const entry = sessions.get(runner.name);
  if (!canRun(entry) || !entry.session.send({ t: "pause", jobId: Number(jobId), paused: !!paused, by })) return false;
  if (paused) pauseSent.set(Number(jobId), entry);
  else pauseSent.delete(Number(jobId));
  return true;
}

/**
 * Asks a socket-mode RTE to stop a job now, when this node holds its socket (else the abort
 * flag reaches the holder at its next round of runnerDispatch).
 *
 * Args:
 *   id (number|string): the job.
 *   runner (object): its runner.
 *
 * Returns:
 *   boolean: true when the cancel was sent from here.
 */
export function cancel(id, runner) {
  // a request's path gives it as a text (as kick)
  const jobId = Number(id);
  const entry = sessions.get(runner.name);
  if (!entry?.session.send({ t: "cancel", jobId })) return false;
  // marked only once the RTE claimed the job : sent while it is handed over, the RTE keeps it a
  // while and applies it when the run comes, and dispatch sends it again after the claim
  if (!handingOver(jobId)) cancelSent.set(jobId, entry);
  return true;
}

// ─── what the RTEs send ───────────────────────────────────────────────────────

/**
 * Whether an RTE may write a job's items : a job of its own runner, held by it or by nobody (not
 * claimed yet, or ended : an item resent after a reconnect), or by an RTE of the same runner
 * (it came back under another id, a new container with its spool). Asked once per job and
 * socket : the answer is kept on the session.
 *
 * Args:
 *   entry (object): the session's entry.
 *   jobId (number): the job.
 *
 * Returns:
 *   Promise<boolean>
 */
function itemAllowed(entry, jobId) {
  if (!entry.allowed.has(jobId)) {
    const check = (async () => {
      const rows = await mysql.do(
        "SELECT j.runner, r.id AS runner_id, j.host, n.role, n.info FROM AnsibleForms.`jobs` j LEFT JOIN AnsibleForms.`nodes` n ON n.id = j.host " +
          "LEFT JOIN AnsibleForms.`runners` r ON r.name = j.runner WHERE j.id=?",
        [jobId],
        true
      );
      const row = rows?.[0];
      // by its id too : renamed on another node, its jobs have the new name before this session
      if (!row || (row.runner !== entry.runner.name && !(row.runner_id && row.runner_id === entry.runner.id))) return false;
      if (!row.host || row.host === entry.rteId) return true;
      return row.role === "rte" && safeParse(row.info, {}, `nodes.info ${row.host}`)?.runner === entry.runner.name;
    })();
    // a failed query is asked again with the next item, never kept as a refusal
    check.catch(() => entry.allowed.delete(jobId));
    // at most ALLOWED_MAX answers kept : a socket that lives for months does not keep one per
    // job it ever wrote (the oldest goes first ; asked again if it ever comes back)
    while (entry.allowed.size >= ALLOWED_MAX) entry.allowed.delete(entry.allowed.keys().next().value);
    entry.allowed.set(jobId, check);
  }
  return entry.allowed.get(jobId);
}

/**
 * Writes one item of a job (in order with the job's others) and acks it. A runner waiting for
 * approval writes nothing, and an RTE writes the jobs of its own runner only (itemAllowed) : what
 * it is refused is dropped, never acked.
 *
 * Args:
 *   entry (object): the session's entry.
 *   msg (object): { jobId, item: { seq, kind, ... } }.
 */
function onItem(entry, msg) {
  const jobId = Number(msg.jobId);
  const item = msg.item || {};
  if (!Number.isInteger(jobId) || jobId <= 0) return;
  if (isPending(entry)) {
    logger.warning(`Job ${jobId}: runner '${entry.runner.name}' waits for approval and sent an item of it: dropped`);
    return;
  }
  const prev = writing.get(jobId) || Promise.resolve();
  const next = prev
    .then(async () => {
      // an item of this socket failed to store : the acks are cumulative, so no later item is
      // acked (it would ack the failed one too) ; the socket closes and the RTE sends again all
      // it has not had acked
      if (entry.storeFailed) return;
      if (!(await itemAllowed(entry, jobId))) {
        // once per job and socket in the log : a misbehaving RTE does not flood it
        if (!entry.refused.has(jobId)) {
          while (entry.refused.size >= ALLOWED_MAX) entry.refused.delete(entry.refused.values().next().value);
          entry.refused.add(jobId);
          logger.warning(`Job ${jobId}: runner '${entry.runner.name}' (${entry.rteId}) sent an item of a job that is not its own: dropped`);
        }
        return;
      }
      await ensureMask(jobId);
      await storeItem(entry, jobId, item);
      entry.session.send({ t: "ack", jobId, seq: item.seq });
    })
    .catch((e) => {
      logger.error(`Job ${jobId}: storing what runner '${entry.runner.name}' sent failed, closing its socket so it sends it again: ${e.message}`);
      entry.storeFailed = true;
      entry.session.close(CLOSE.GOING_AWAY, "an item could not be stored: send again");
    })
    .finally(() => {
      if (writing.get(jobId) === next) writing.delete(jobId);
    });
  writing.set(jobId, next);
}

/**
 * A builder's last line, as every runner's closing line : ok: [...] when the build succeeded,
 * [ERROR]: ... in the error stream when it failed ; an aborted build's as it came.
 *
 * Args:
 *   item (object): the end item, { status, stream, message }.
 *
 * Returns:
 *   object: { stream, message }.
 */
export function closingLine(item) {
  const message = String(item.message ?? "");
  if (!message || /^(ok: \[|\[ERROR\])/.test(message)) return { stream: item.stream, message: item.message };
  if (item.status === "success") return { stream: "stdout", message: `ok: [${message}]` };
  if (item.status === "failed") return { stream: "stderr", message: `[ERROR]: ${message}` };
  return { stream: item.stream, message: item.message };
}

/**
 * Stores one item : each kind as a database-mode RTE wrote it itself, every one of them safe to
 * store twice (an item resent after a reconnect).
 *
 * Args:
 *   entry (object): the session's entry.
 *   jobId (number): the job.
 *   item (object): { kind, ... }.
 *
 * Returns:
 *   Promise<void>
 */
async function storeItem(entry, jobId, item) {
  switch (item.kind) {
    case "output":
      await Job.createOutputOnce({ ...item.record, job_id: jobId });
      break;
    // events, the log and the process's start : as a database-mode RTE writes them (rte/jobio-db.js),
    // masked there ; the host is the RTE this socket says it is, never what the item says
    case "events":
      await dbJobIO.writeEvents(jobId, item.events);
      break;
    case "log":
      await dbJobIO.setJobLog(jobId, item.content || "");
      break;
    case "started":
      await dbJobIO.started(jobId, item.pid || null, entry.rteId);
      break;
    case "exited":
      await mysql.do("UPDATE AnsibleForms.`jobs` SET pid=NULL WHERE id=?", [jobId]);
      break;
    case "end": {
      // the end, its last line and its notifications : sent from here, never from the RTE. A
      // builder's last line is said as every runner's closing line is (ok: [...], [ERROR]: ...),
      // so the job's page shows it under the build's card, not in it
      const last = entry.runner?.type === "builder" ? closingLine(item) : { stream: item.stream, message: item.message };
      await Job.endJobStatus(jobId, item.order, last.stream, item.status, last.message, item.artifacts || {}, { rethrow: true });
      if (item.status === "aborted") await Job.resetAbortRequested(jobId).catch(() => {});
      await mysql.do("UPDATE AnsibleForms.`jobs` SET host=NULL, pid=NULL WHERE id=?", [jobId]);
      forgetJob(jobId);
      break;
    }
    // the playbook holds before its next task (a pause reached), or goes on : its status moves
    // (the plugin wrote the line that says so in the output)
    case "paused":
      if (await Job.markPaused(jobId)) logger.notice(`Job ${jobId}: paused after task ${item.after || "?"}`);
      break;
    case "resumed":
      await Job.markResumed(jobId);
      break;
    // a resumable playbook's checkpoints : sealed by the RTE for its runner's token, stored
    // encrypted (lib/jobCheckpoints.js), never shown
    case "checkpoints":
      await storeCheckpoints(jobId, openJobSecrets(item.sealed, entry.runner.token, jobId));
      break;
    case "abandon":
      if (await abandonJobs({ id: jobId })) {
        await Job.printJobOutput(`[ERROR]: ${item.message || "the runner lost the job"}`, "stderr", jobId, (await Job.lastOrder(jobId)) + 1);
        publish("jobs");
      }
      forgetJob(jobId);
      break;
    default:
      logger.debug(`Job ${jobId}: an item of an unknown kind '${item.kind}' (a newer runner) was skipped`);
  }
}

/**
 * An RTE asks for the files of a job (fetch) : sent when they are the files of a job sent to
 * it on this socket, never to a runner waiting for approval.
 *
 * Args:
 *   entry (object): the session's entry.
 *   msg (object): { hash, id (its transfer's, none from an older RTE) }.
 */
function onFetch(entry, msg) {
  const hash = String(msg.hash || "");
  // said back in every answer : the RTE tells this transfer's from an earlier one's
  const about = { hash, ...(msg.id === undefined ? {} : { id: String(msg.id).slice(0, 64) }) };
  if (isPending(entry) || !entry.hashes.has(hash)) {
    logger.warning(`Runner '${entry.runner.name}' asked for files that were not sent to it (${hash.slice(0, 12)}): refused`);
    entry.session.send({ t: "file", ...about, error: "these files were not sent to this runner" });
    return;
  }
  sendFiles(entry, about).catch((e) => logger.error(`Runner '${entry.runner.name}': sending files: ${e.message}`));
}

/**
 * Sends a bundle an RTE asked for, in chunks : one send at a time per session and bundle. An RTE
 * waits for one transfer of a bundle however many jobs need it, so asked again it gave the first
 * up, and that one stops here. It also stops once the socket is closed, and once the RTE no longer
 * waits (FETCH_TIMEOUT_MS) : an older RTE, whose fetch has no id, would take the chunks still
 * coming for those of its next transfer.
 *
 * Args:
 *   entry (object): the session's entry.
 *   about (object): { hash (the bundle's), id (the transfer's, when the RTE gave one) }.
 *
 * Returns:
 *   Promise<void>
 */
async function sendFiles(entry, about) {
  const { hash } = about;
  const until = Date.now() + FETCH_TIMEOUT_MS;
  const sends = filesSent.get(entry) || new Map();
  filesSent.set(entry, sends);
  // this send : the newest of the bundle on this session, or it stops
  const mine = {};
  sends.set(hash, mine);
  const wanted = () => entry.session.open && sends.get(hash) === mine && Date.now() < until;
  try {
    await sendBundle(entry, about, wanted);
  } finally {
    if (sends.get(hash) === mine) sends.delete(hash);
  }
}

/**
 * Reads a bundle and sends its chunks, while they are wanted (sendFiles).
 *
 * Args:
 *   entry (object): the session's entry.
 *   about (object): { hash, id }.
 *   wanted (function): () => boolean : whether the RTE still waits for this send.
 *
 * Returns:
 *   Promise<void>
 */
async function sendBundle(entry, about, wanted) {
  const { hash } = about;
  const b = await bundleByHash(hash);
  if (!wanted()) return;
  if (!b) {
    entry.session.send({ t: "file", ...about, error: "this controller node does not have these files (they changed since): the job is sent again" });
    return;
  }
  logger.info(`Runner '${entry.runner.name}': sending the job files ${hash.slice(0, 12)} (${Math.round(b.size / 1024)} KB)`);
  await readChunks(b.file, CHUNK_BYTES, async (buf, last) => {
    // given up while this chunk was read : the rest is not read
    if (!wanted()) return false;
    entry.session.send({ t: "file", ...about, data: buf.toString("base64"), last, sha256: last ? b.sha256 : undefined });
    // a slow link : the socket's buffer drains before the next chunk
    while (entry.session.ws.bufferedAmount > 4 * CHUNK_BYTES && wanted()) await new Promise((r) => setTimeout(r, 50));
    return wanted();
  });
}

// ─── start and stop ───────────────────────────────────────────────────────────

/**
 * Starts the controller's side of the RTE sockets on a controller node : takes the upgrades of the HTTP
 * server, dials the inbound RTEs whose lease it gets, and sends the jobs waiting.
 *
 * Args:
 *   httpServer (Server): the controller's HTTP(S) server.
 *
 * Returns:
 *   { stop: function }: closes every socket (the process stops).
 */
export function startRteHub(httpServer) {
  if (started) return { stop: () => {} };
  started = true;
  wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  httpServer.on("upgrade", (req, socket, head) => {
    if (!handleUpgrade(req, socket, head)) socket.destroy();
  });
  // the hub's own loops, on their timers at their settings' seconds, armed again when one changes :
  // each run kept in memory for Jobs > System and summed in a row every hour, a failure warned of
  // once per distinct error and written as a row once a minute at most ; Run now runs one pass of
  // the same work, written as its own row (lib/hubLoops.js)
  startLoops({ runnerDispatch: dispatch, runnerDial: dialInbound, runnerPrune: pruneEnded });
  setTimeout(() => dialInbound().catch(() => {}), 2000).unref?.();
  logger.notice(`Taking runner sockets on ${appConfig.baseUrl || ""}${APP_SOCKET_PATH}`);
  return {
    stop() {
      stopLoops();
      for (const e of sessions.values()) e.session.close(CLOSE.GOING_AWAY, "the controller node stops");
    },
  };
}

/**
 * Whether a runner talks over a socket.
 *
 * Args:
 *   runner (object): the runner.
 *
 * Returns:
 *   boolean
 */
export function isSocketRunner(runner) {
  return (runner?.type === "rte" || runner?.type === "builder") && SOCKET_MODES.includes(runner.rte_mode);
}

/**
 * Whether this node holds a runner's socket, open and welcomed.
 *
 * Args:
 *   name (string): the runner.
 *
 * Returns:
 *   boolean
 */
export function holdsSocket(name) {
  const e = sessions.get(name);
  return !!(e?.hello && e.session.open);
}

// for the tests
/**
 * Closes a runner's socket on this node (a runner rejected or deleted) ; another node holding it
 * closes it once the runner is gone from the database (its dispatch finds no runner).
 *
 * Args:
 *   name (string): the runner.
 *   reason (string): said to the RTE.
 */
export function dropSocket(name, reason) {
  const entry = sessions.get(name);
  if (entry) entry.session.close(CLOSE.UNAUTHORIZED, reason);
}

export { filesMode, sendSettings, dialReports, sessions, waiting, cancelSent, pauseSent, syncPauses, claims, sending, masked, pruneEnded, ALLOWED_MAX, warnPlain, dialing, dispatch, dialInbound, storeItem, sendJob, onItem, onFetch, adopt, renewTick, abandonLost, NODE_DEAD_SECONDS };

export default { startRteHub, handleUpgrade, authenticate, registerHandler, kick, cancel, pause, socketState, isSocketRunner, holdsSocket, pushSettings };
