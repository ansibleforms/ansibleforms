/******************************************************************/
/*                                                                */
/*  Approve and Reject from Slack : the Socket Mode connections   */
/*  of the Slack app channels (Connections > Notifications, a     */
/*  Slack channel with delivery app).                             */
/*                                                                */
/*  Nothing calls AnsibleForms in : the worker opens an outbound  */
/*  WebSocket to Slack (apps.connections.open with the app-level  */
/*  token, then the wss address it gives), and Slack sends the    */
/*  clicks of the buttons over it. One connection per app-level   */
/*  token, on the process holding the worker lock only : Slack    */
/*  hands each click to ONE connection of an app, so two          */
/*  AnsibleForms instances sharing one Slack app lose clicks.     */
/*                                                                */
/*  A click :                                                     */
/*    1. acknowledged at once (Slack retries after 3 seconds),    */
/*       a delivery seen before dropped                           */
/*    2. checked : one of our buttons, the message one we posted  */
/*       for that job and stage (approval_messages), the team     */
/*       the channel's bot belongs to, the stage still running    */
/*    3. who clicked : their Slack email (users.info) to a user   */
/*       of the app who signed in before, with their roles        */
/*    4. the vote, through Job.approve or Job.reject as the GUI's */
/*       (delegation, quorum, four eyes), said ", in Slack" in    */
/*       the job's output, and audited                            */
/*    5. a refusal said to the clicker alone (an ephemeral        */
/*       message through the click's response_url) ; the message */
/*       itself is edited by ApprovalMessage.changed              */
/*                                                                */
/******************************************************************/
import axios from "axios";
import WebSocket from "ws";
import logger from "./logger.js";
import i18n from "./i18n.js";
import mysql from "../models/db.model.js";
import { holdsWorkerLock } from "./workerLock.js";
import NotificationChannel, { isSlackApp } from "../models/notificationChannel.model.js";
import { slackApi, slackToken, readSlackValue, SLACK_ACTIONS } from "./notifiers.js";
import { safeParse } from "./safejson.js";
import { currentOf } from "./approvalStages.js";
import { asUser, configRoles } from "../models/approvalDelegation.model.js";
import Audit from "../models/audit.model.js";
import { listNodes } from "./nodes.js";

// how often the connections are compared with the channels, besides a change notice
const RECONCILE_MS = 60000;
// the wait before a connection is opened again : doubled on each failure, up to the last
const BACKOFF_MS = [1000, 2000, 5000, 10000, 30000, 60000];
// how long a Slack user's email and a channel's team are kept
const CACHE_MS = 5 * 60000;
// the envelopes remembered, so a delivery Slack retries is handled once
const SEEN_MAX = 1000;
// how long an ephemeral reply may take
const REPLY_TIMEOUT_MS = 10000;

// app-level token (hashed) -> its connection
const connections = new Map();
// a channel whose app-level token could not be read : its name -> the reason
const tokenErrors = new Map();
// the envelope ids handled, oldest first
const seen = new Set();
// Slack user id -> { email, at }
const emails = new Map();
// channel name -> { team, enterprise, at } : the team its bot token belongs to (auth.test)
const teams = new Map();
let timer = null;
let reconciling = null;
// what the channels' teams were asked with (name, bot token, Web API address) at the last check :
// the cache of their teams is emptied only when it changes, not at every periodic check
let teamsAskedWith = "";

// ─── small helpers (pure : the tests read them) ───────────────────────────────

// an id per distinct app-level token, in this process's memory only : a connection is kept by
// it, so a log or a state never shows the token, and no hash of the secret is ever made
const tokenIds = new Map();

/**
 * The key a connection is kept by : an id given to each distinct app-level token (app-1,
 * app-2...), never the token itself nor a hash of it, so a log or a state never shows it.
 *
 * Args:
 *   token (string): the app-level token.
 *
 * Returns:
 *   string: the key.
 */
export function tokenKey(token) {
  const value = String(token);
  if (!tokenIds.has(value)) tokenIds.set(value, `app-${tokenIds.size + 1}`);
  return tokenIds.get(value);
}

// the hosts of the Web API addresses the Slack app channels name (GovSlack, a test server) :
// a click's response_url may point there too, besides Slack's own
let apiHosts = new Set();

/**
 * The address a click's answer may be sent to : its response_url when it is Slack's own (https,
 * slack.com or one of its subdomains, slack-gov.com) or on the host of a Slack app channel's
 * Web API address ; null otherwise, so a forged payload never makes the server call elsewhere.
 *
 * Args:
 *   responseUrl (string): the click's response_url.
 *   hosts (Set<string>): the channels' Web API hosts.
 *
 * Returns:
 *   string|null: the address, rebuilt from its parts, or null.
 */
export function safeResponseUrl(responseUrl, hosts = apiHosts) {
  let url;
  try {
    url = new URL(String(responseUrl || ""));
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const slack = ["slack.com", "slack-gov.com"].some((d) => host === d || host.endsWith(`.${d}`));
  if (slack && url.protocol === "https:") return `https://${url.host}${url.pathname}${url.search}`;
  if (hosts.has(url.host.toLowerCase()) && (url.protocol === "https:" || url.protocol === "http:")) return `${url.protocol}//${url.host}${url.pathname}${url.search}`;
  return null;
}

/**
 * The wait before the next try to open a connection, after a number of failures in a row.
 *
 * Args:
 *   failures (number): the failures so far (0 : the first try again).
 *
 * Returns:
 *   number: milliseconds.
 */
export function backoffMs(failures) {
  const n = Math.max(0, Number(failures) || 0);
  return BACKOFF_MS[Math.min(n, BACKOFF_MS.length - 1)];
}

/**
 * Whether an envelope was handled already ; it is remembered from now on. The oldest are
 * forgotten past SEEN_MAX.
 *
 * Args:
 *   id (string): the envelope's id.
 *
 * Returns:
 *   boolean: true when seen before.
 */
export function seenBefore(id) {
  if (!id) return false;
  if (seen.has(id)) return true;
  seen.add(id);
  if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
  return false;
}

/**
 * The click a block_actions payload carries, when it is one of our Approve or Reject buttons :
 * the choice, the job and round its value names, the channel and the message clicked in, who
 * clicked and their team. A click on the link to the job, or on another app's button, is none.
 *
 * Args:
 *   payload (object): the interactive payload Slack sent.
 *
 * Returns:
 *   object|null: { decision, job, round, channel, ts, user, team, enterprise, responseUrl }.
 */
export function clickOf(payload) {
  if (payload?.type !== "block_actions") return null;
  const action = Array.isArray(payload.actions) ? payload.actions[0] : null;
  if (!action || action.url || action.action_id === SLACK_ACTIONS.open) return null;
  if (action.action_id !== SLACK_ACTIONS.approve && action.action_id !== SLACK_ACTIONS.reject) return null;
  const value = readSlackValue(action.value);
  if (!value) return null;
  // the button says which choice ; a value naming the other is not ours
  const decision = action.action_id === SLACK_ACTIONS.approve ? "approve" : "reject";
  if (value.decision !== decision) return null;
  return {
    decision,
    job: value.job,
    round: value.round,
    channel: String(payload.channel?.id || payload.container?.channel_id || ""),
    ts: String(payload.message?.ts || payload.container?.message_ts || ""),
    user: String(payload.user?.id || ""),
    team: String(payload.user?.team_id || payload.team?.id || ""),
    enterprise: String(payload.enterprise?.id || payload.team?.enterprise_id || ""),
    responseUrl: payload.response_url || "",
  };
}

/**
 * Whether a click comes from the workspace the channel's bot belongs to : its team, or its
 * Enterprise Grid organisation.
 *
 * Args:
 *   click (object): the click (clickOf).
 *   team (object): { team, enterprise } of the channel's bot (auth.test).
 *
 * Returns:
 *   boolean: true when it does.
 */
export function sameWorkspace(click, team) {
  if (!team?.team) return false;
  if (click.team && click.team === team.team) return true;
  return !!(click.enterprise && team.enterprise && click.enterprise === team.enterprise);
}

// ─── the state each channel shows (its page's Connection) ─────────────────────

/**
 * The state of each Slack app channel's connection on this process : connected, connecting or
 * error, with a reason, and since when. What the channel's page shows (read on the worker, or
 * from the worker's heartbeat on another node).
 *
 * Returns:
 *   object: channel name -> { state, message, since }.
 */
export function slackStates() {
  const out = {};
  for (const conn of connections.values()) {
    for (const name of conn.channels) out[name] = { state: conn.state, message: conn.message || "", since: conn.since };
  }
  for (const [name, message] of tokenErrors) out[name] = { state: "error", message, since: null };
  return out;
}

/**
 * The state of each Slack app channel's connection, as any node knows it : this process's when it
 * holds the worker lock, else what the worker said in its last heartbeat (lib/nodes.js).
 *
 * Returns:
 *   Promise<object>: channel name -> { state, message, since } ; empty when no worker answers.
 */
export async function connectionStates() {
  if (holdsWorkerLock()) return slackStates();
  const nodes = await listNodes().catch(() => []);
  const worker = nodes.find((n) => n.isWorker && n.alive);
  return worker?.info?.slack || {};
}

/**
 * A Slack app's failure with what to do about it, in the admin's language : the bot not invited
 * to the channel, a token refused, a scope missing ; else as it is.
 *
 * Args:
 *   err (Error): the failure (err.slackError : Slack's error).
 *   req (object): the request, for its language.
 *
 * Returns:
 *   Error: the failure to answer with.
 */
export function slackHint(err, req) {
  const hint = { not_in_channel: "slackNotInChannel", channel_not_found: "slackChannelNotFound", invalid_auth: "slackInvalidAuth", not_authed: "slackInvalidAuth", missing_scope: "slackMissingScope", not_allowed_token_type: "slackWrongToken" }[err?.slackError];
  return hint ? new Error(`${i18n.t(req, `notifications.${hint}`)} (${err.slackError})`, { cause: err }) : err;
}

/**
 * Checks a Slack app channel's token for its Test : the bot token (auth.test, its team kept), or
 * the app-level token (apps.connections.open : Socket Mode turned on, an xapp- token with
 * connections:write). The address Slack gives is not connected to : only the worker connects.
 *
 * Args:
 *   channel (object): the channel, as stored (decrypted).
 *   which (string): bot or app.
 *   req (object): the request, for the language of a failure.
 *
 * Returns:
 *   Promise<void>
 *
 * Raises:
 *   Error: the token was refused, said with what to do about it.
 */
export async function checkSlackApp(channel, which, req = null) {
  try {
    if (which === "app") await slackApi(channel, "apps.connections.open", {}, { token: "app" });
    else teams.set(channel.name, await slackApi(channel, "auth.test", {}).then((r) => ({ team: String(r.team_id || ""), enterprise: String(r.enterprise_id || ""), at: Date.now() })));
  } catch (err) {
    throw slackHint(err, req);
  }
}

// ─── the connections ──────────────────────────────────────────────────────────

/**
 * Sets a connection's state, said in the log when it changes.
 *
 * Args:
 *   conn (object): the connection.
 *   state (string): connected, connecting, error or closed.
 *   message (string): why, for an error.
 */
function setState(conn, state, message = "") {
  const changed = conn.state !== state || conn.message !== message;
  conn.state = state;
  conn.message = message;
  if (!changed) return;
  conn.since = new Date().toISOString();
  const names = [...conn.channels].join(", ");
  if (state === "connected") logger.notice(`Slack app channel(s) ${names}: connected to Slack (Socket Mode)`);
  else if (state === "error") logger.warning(`Slack app channel(s) ${names}: ${message}`);
}

/**
 * Opens a connection : asks Slack for its address with the app-level token (apps.connections.open),
 * then connects. A failure tries again later, waiting longer each time.
 *
 * Args:
 *   conn (object): the connection.
 */
async function open(conn) {
  if (conn.closing || conn.ws) return;
  clearTimeout(conn.retry);
  setState(conn, "connecting");
  const channel = conn.channel();
  let url;
  try {
    if (!channel) throw new Error("no Slack app channel uses it any more");
    const res = await slackApi(channel, "apps.connections.open", {}, { token: "app" });
    url = res.url;
    if (!url) throw new Error("Slack gave no address to connect to");
  } catch (err) {
    setState(conn, "error", reasonOf(err));
    schedule(conn);
    return;
  }
  if (conn.closing) return;
  const ws = new WebSocket(url);
  conn.ws = ws;
  ws.on("message", (data) => {
    onMessage(conn, ws, data).catch((err) => logger.warning(`Slack app: a message could not be handled: ${err.message || err}`));
  });
  ws.on("error", (err) => setState(conn, "error", err.message || String(err)));
  ws.on("close", () => {
    if (conn.ws === ws) conn.ws = null;
    if (conn.closing) {
      setState(conn, "closed");
      return;
    }
    // Slack closes a connection now and then (a refresh, a deploy) : opened again
    if (conn.state !== "error") setState(conn, "connecting");
    schedule(conn);
  });
}

/**
 * Opens a connection again after its wait, each failure in a row waiting longer.
 *
 * Args:
 *   conn (object): the connection.
 */
function schedule(conn) {
  if (conn.closing) return;
  clearTimeout(conn.retry);
  const wait = backoffMs(conn.failures++);
  conn.retry = setTimeout(() => open(conn), wait);
  conn.retry.unref?.();
}

/**
 * Closes a connection for good : its channel is gone or changed, or this process no longer holds
 * the worker lock.
 *
 * Args:
 *   conn (object): the connection.
 */
function close(conn) {
  conn.closing = true;
  clearTimeout(conn.retry);
  const ws = conn.ws;
  conn.ws = null;
  try {
    ws?.close();
  } catch {
    // already closed
  }
  setState(conn, "closed");
}

/**
 * Handles what Slack sends over a connection : hello (connected), disconnect (Slack asks it to
 * open a new one), and the envelopes, each acknowledged at once.
 *
 * Args:
 *   conn (object): the connection.
 *   ws (WebSocket): its socket.
 *   data (Buffer|string): the message.
 *
 * Returns:
 *   Promise<void>
 */
async function onMessage(conn, ws, data) {
  const msg = safeParse(String(data), null, "Slack Socket Mode message");
  if (!msg) return;
  if (msg.type === "hello") {
    conn.failures = 0;
    setState(conn, "connected");
    return;
  }
  if (msg.type === "disconnect") {
    // a refresh Slack asks for : a new connection, at once
    conn.failures = 0;
    if (msg.reason === "link_disabled") setState(conn, "error", "Socket Mode is turned off in the Slack app");
    try {
      ws.close();
    } catch {
      // closed already
    }
    return;
  }
  // every envelope acknowledged first, within Slack's 3 seconds, whatever comes of it
  if (msg.envelope_id) ws.send(JSON.stringify({ envelope_id: msg.envelope_id }));
  if (msg.type !== "interactive" || seenBefore(msg.envelope_id)) return;
  const click = clickOf(msg.payload);
  if (!click) return;
  await handleClick(click, conn);
}

/**
 * Compares the connections with the Slack app channels turned on : one per app-level token,
 * opened when missing, closed when no channel uses it any more ; all closed on a process that
 * does not hold the worker lock. Never throws.
 *
 * Returns:
 *   Promise<void>
 */
export function reconcileSlackSockets() {
  // one at a time : a change notice and the timer may meet
  if (reconciling) return reconciling;
  reconciling = (async () => {
    try {
      if (!holdsWorkerLock()) {
        stopSlackSockets();
        return;
      }
      const channels = ((await NotificationChannel.findAll()) || []).filter((c) => c.enabled && isSlackApp(c));
      apiHosts = new Set(
        channels
          .map((c) => {
            try {
              return c.api_url ? new URL(c.api_url).host.toLowerCase() : null;
            } catch {
              return null;
            }
          })
          .filter(Boolean),
      );
      const wanted = new Map();
      tokenErrors.clear();
      for (const channel of channels) {
        let token;
        try {
          token = await slackToken(channel, "app");
        } catch (err) {
          tokenErrors.set(channel.name, err.message || String(err));
          continue;
        }
        const key = tokenKey(token);
        if (!wanted.has(key)) wanted.set(key, []);
        wanted.get(key).push(channel.name);
      }
      for (const [key, conn] of connections) {
        if (wanted.has(key)) continue;
        close(conn);
        connections.delete(key);
      }
      for (const [key, names] of wanted) {
        let conn = connections.get(key);
        if (!conn) {
          conn = { key, channels: new Set(), state: "closed", message: "", since: null, ws: null, retry: null, failures: 0, closing: false, channel: () => null };
          connections.set(key, conn);
        }
        conn.channels = new Set(names);
        // the channel the connection asks Slack for its address with : the first that uses it
        const first = channels.find((c) => c.name === names[0]) || null;
        conn.channel = () => first;
        if (!conn.ws && !conn.retry) open(conn);
      }
      // a channel changed (its bot token or its Web API address) : its team asked again
      const askedWith = JSON.stringify(channels.map((c) => [c.name, c.token_credential, c.api_url || ""]).sort());
      if (askedWith !== teamsAskedWith) {
        teams.clear();
        teamsAskedWith = askedWith;
      }
    } catch (err) {
      logger.warning(`Slack app connections could not be checked: ${err.message || err}`);
    } finally {
      reconciling = null;
    }
  })();
  return reconciling;
}

/**
 * Starts the Slack app connections on the worker : now, then every RECONCILE_MS (a change notice
 * of the channels or the credentials reconciles at once, init/cluster.js).
 */
export function startSlackSockets() {
  if (timer) return;
  reconcileSlackSockets();
  timer = setInterval(() => reconcileSlackSockets(), RECONCILE_MS);
  timer.unref?.();
}

/**
 * Closes every connection (the worker lock lost, a stop).
 */
export function stopSlackSockets() {
  for (const conn of connections.values()) close(conn);
  connections.clear();
}

// ─── a click ──────────────────────────────────────────────────────────────────

/**
 * What a failure is said as : Slack's error, else the message ; never a token.
 *
 * Args:
 *   err (Error): the failure.
 *
 * Returns:
 *   string: the reason.
 */
function reasonOf(err) {
  return err?.slackError || err?.message || String(err);
}

/**
 * Tells the clicker alone (an ephemeral message through the click's response_url), never
 * replacing the message.
 *
 * Args:
 *   click (object): the click.
 *   text (string): what to say.
 *
 * Returns:
 *   Promise<void>
 */
async function reply(click, text) {
  const url = safeResponseUrl(click.responseUrl);
  if (!url) return;
  try {
    await axios({
      url,
      method: "POST",
      data: { response_type: "ephemeral", replace_original: false, text },
      timeout: REPLY_TIMEOUT_MS,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    logger.warning(`Slack app: the reply to a click on job ${click.job} could not be sent: ${err.message || err}`);
  }
}

/**
 * The team a channel's bot belongs to (auth.test), kept CACHE_MS.
 *
 * Args:
 *   channel (object): the channel.
 *
 * Returns:
 *   Promise<object>: { team, enterprise }.
 */
async function teamOf(channel) {
  const kept = teams.get(channel.name);
  if (kept && Date.now() - kept.at < CACHE_MS) return kept;
  const res = await slackApi(channel, "auth.test", {});
  const team = { team: String(res.team_id || ""), enterprise: String(res.enterprise_id || ""), at: Date.now() };
  teams.set(channel.name, team);
  return team;
}

/**
 * A Slack user's email (users.info, the users:read.email scope), kept CACHE_MS.
 *
 * Args:
 *   channel (object): the channel whose bot asks.
 *   userId (string): the Slack user.
 *
 * Returns:
 *   Promise<string>: the email, '' when Slack gives none.
 */
async function emailOf(channel, userId) {
  const kept = emails.get(userId);
  if (kept && Date.now() - kept.at < CACHE_MS) return kept.email;
  const res = await slackApi(channel, "users.info", { user: userId });
  const email = String(res.user?.profile?.email || "").trim().toLowerCase();
  emails.set(userId, { email, at: Date.now() });
  return email;
}

/**
 * The users of the app an email belongs to : local users, and directory users who signed in
 * before (a row of directory_users), as type/username.
 *
 * Args:
 *   email (string): the email, lower case.
 *
 * Returns:
 *   Promise<string[]>: the users.
 */
export async function usersByEmail(email) {
  if (!email) return [];
  const local = (await mysql.do("SELECT username FROM AnsibleForms.`users` WHERE LOWER(email) = ?", [email])) || [];
  const directory = (await mysql.do("SELECT type, username FROM AnsibleForms.`directory_users` WHERE LOWER(email) = ?", [email])) || [];
  return [...local.map((r) => `local/${r.username}`), ...directory.map((r) => `${r.type}/${r.username}`)];
}

/**
 * The vote a user gave already in a round, as themselves : approve, reject or null.
 *
 * Args:
 *   jobId (number): the job.
 *   round (string): the round.
 *   user (object): the user.
 *
 * Returns:
 *   Promise<string|null>: their vote.
 */
async function ownVote(jobId, round, user) {
  const rows = await mysql.do(
    "SELECT vote FROM AnsibleForms.`approval_votes` WHERE job_id = ? AND round = ? AND `user` = ? AND user_type = ? LIMIT 1",
    [jobId, round, user.username, user.type || "local"],
  );
  return rows?.[0]?.vote || null;
}

/**
 * Handles one click on an Approve or Reject button : checks it, finds who clicked, votes for
 * them, and tells them alone why when it is refused. Never throws.
 *
 * Args:
 *   click (object): the click (clickOf).
 *   conn (object): the connection it came over.
 *
 * Returns:
 *   Promise<string>: what came of it (voted, repeated, or the refusal's key), for the log and the
 *     tests.
 */
export async function handleClick(click, conn = null) {
  const say = async (key, vars = {}) => {
    await reply(click, i18n.t(null, `notifications.${key}`, { id: click.job, ...vars }));
    return key;
  };
  try {
    // step 1 : the message is one we posted, in a channel of this connection, for that job and round
    const rows = (await mysql.do(
      "SELECT * FROM AnsibleForms.`approval_messages` WHERE channel_type = 'slack' AND chat_id = ? AND message_id = ? AND job_id = ? AND round = ? LIMIT 1",
      [click.channel, click.ts, click.job, click.round],
    )) || [];
    const row = rows[0];
    if (!row || (conn && !conn.channels.has(row.channel))) return await say("slackUnknownMessage");
    const channel = await NotificationChannel.findByName(row.channel);
    if (!channel || !channel.enabled || !isSlackApp(channel)) return await say("slackUnknownMessage");
    // step 2 : clicked in the workspace of the channel's bot
    if (!sameWorkspace(click, await teamOf(channel))) return await say("slackOtherWorkspace");
    // step 3 : the stage still runs
    const found = (await mysql.do("SELECT id, status, approval, user, user_type, form FROM AnsibleForms.`jobs` WHERE id = ?", [click.job])) || [];
    const job = found[0];
    const approval = job ? safeParse(job.approval, null, `job.approval id=${click.job}`) : null;
    const decided = !job || job.status !== "approve" || currentOf(approval)?.round !== click.round;
    // step 4 : who clicked, by their Slack email
    const refs = await usersByEmail(await emailOf(channel, click.user));
    const roles = refs.length ? await configRoles() : null;
    const candidates = await Promise.all(refs.map((ref) => asUser(ref, roles)));
    const active = candidates.filter((u) => u.known && !u.blocked);
    // a stage over : the click that ended it, repeated (a retry after a failover, a second
    // click), is no error ; any other click is told it is decided
    if (decided) {
      for (const user of active) {
        if (job && (await ownVote(job.id, click.round, user)) === click.decision) return "repeated";
      }
      return await say("slackDecided");
    }
    if (!refs.length) return await say("slackUnknownUser");
    if (!active.length) return await say("slackBlocked");
    const { default: Job } = await import("../models/job.model.js");
    // step 5 : the one who may make this choice ; a repeat of a vote already given is no error
    const allowed = [];
    for (const user of active) {
      if ((await Job.decisionsFor(user, job))?.[click.decision]) allowed.push(user);
    }
    for (const user of active) {
      if ((await ownVote(job.id, click.round, user)) === click.decision) return "repeated";
    }
    if (!allowed.length) return await say("slackNotApprover");
    if (allowed.length > 1) return await say("slackAmbiguous");
    const user = allowed[0];
    // step 6 : the vote, as the GUI's ; the message is edited by ApprovalMessage.changed
    try {
      if (click.decision === "approve") await Job.approve(user, job.id, null, null, { via: "Slack" });
      else await Job.reject(user, job.id, null, null, { via: "Slack" });
    } catch (err) {
      if (err?.code === "ALREADY_VOTED") {
        if ((await ownVote(job.id, click.round, user)) === click.decision) return "repeated";
        return await say("slackAlreadyVoted");
      }
      Audit.log({ user, action: click.decision === "approve" ? "job.approve" : "job.reject", outcome: "denied", targetType: "job", target: String(job.id), detail: { via: "slack" } });
      // a refusal the job model says itself (their own job, a stage they approved before)
      if (err?.code === "OWN_JOB" || err?.code === "SAME_APPROVER") return await say("slackRefused", { reason: err.message });
      if (/no longer|not in (approval|rejectable) status/i.test(String(err?.message || ""))) return await say("slackDecided");
      logger.warning(`Slack app: the ${click.decision} of ${user.type}/${user.username} on job ${job.id} failed: ${err.message || err}`);
      return await say("slackFailed", { reason: err.message || String(err) });
    }
    logger.notice(`Job ${job.id}: ${click.decision === "approve" ? "approved" : "rejected"} by ${user.type}/${user.username} in Slack (${row.channel})`);
    Audit.log({ user, action: click.decision === "approve" ? "job.approve" : "job.reject", outcome: "success", targetType: "job", target: String(job.id), detail: { via: "slack", channel: row.channel } });
    return "voted";
  } catch (err) {
    logger.warning(`Slack app: a click on job ${click.job} could not be handled: ${err.message || err}`);
    return say("slackFailed", { reason: reasonOf(err) });
  }
}

/**
 * Forgets what is cached and remembered (the tests).
 */
export function _resetForTests() {
  stopSlackSockets();
  tokenErrors.clear();
  seen.clear();
  emails.clear();
  teams.clear();
  clearInterval(timer);
  timer = null;
  reconciling = null;
}

export default { startSlackSockets, stopSlackSockets, reconcileSlackSockets, slackStates, connectionStates, handleClick };
