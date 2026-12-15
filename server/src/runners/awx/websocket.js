/******************************************************************/
/*                                                                */
/*  The AWX websocket (and Ascender's, AAP's : the same stream) : */
/*  the workflows the app follows on a runner, told by AWX the    */
/*  moment one of their nodes changes, rather than found by a     */
/*  poll (#1612). Opt in with AWX_WEBSOCKET.                      */
/*                                                                */
/*  One socket per runner (its address and its credentials),      */
/*  shared by every workflow followed on it. A pushed event does  */
/*  not replace the REST reads that print a node's output and     */
/*  build the graph : it wakes the workflow's tracker, which      */
/*  reads then, and only then : a followed workflow is not polled */
/*  (its nodes' changes come on workflow_events, its own end on   */
/*  jobs status_changed), one read every safetySeconds aside. A   */
/*  single job is followed the same way : its output's events on  */
/*  job_events, its end on jobs status_changed.                   */
/*                                                                */
/*  Polling stays the fallback : a workflow the socket does not   */
/*  follow (not yet subscribed, refused, or the socket down for   */
/*  longer than AWX_WEBSOCKET_FALLBACK_SECONDS) is polled as      */
/*  without the setting.                                          */
/*                                                                */
/******************************************************************/
import axios from "axios";
import WebSocket from "ws";
import logger from "../../lib/logger.js";
import appConfig from "../../../config/app.config.js";
import { getHttpsAgent } from "../common.js";

// ---------------------------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------------------------

// Kept in an object : a test shortens them.
//   retryMs      : the waits before the next connection after a failure, one after the other,
//                  the last one repeated
//   refusedMs    : the wait after AWX refused the subscription (a session or a token AWX no
//                  longer takes) : a refusal is not a blip, it is tried again rarely
//   pingMs       : a ping this often ; a socket that answered none since the last one is dead
//   handshakeMs  : the longest a login or the socket's opening may take
//   safetySeconds: the longest wait between two reads of a workflow the socket follows,
//                  without an event : one AWX lost is still seen (its nodes' changes and its
//                  own end are pushed, so this is not a poll)
//   settleMs     : the wait after an event before the read : the events AWX pushes together
//                  (a node ends, the next is pending, waiting, running) make one read
//   jobSettleMs  : the same for a single job, whose output pushes an event per line : a busy
//                  job is read about as often as it was polled, a quiet one not at all
export const WEBSOCKET_TIMING = {
  retryMs: [1000, 2000, 5000, 10000, 30000, 60000],
  refusedMs: 300000,
  pingMs: 30000,
  handshakeMs: 10000,
  safetySeconds: 300,
  settleMs: 500,
  jobSettleMs: 1500,
};

// what a socket follows : a workflow job (its nodes' changes) or a single job (its output's
// events), each by the group AWX pushes them on
const GROUPS = { workflow: "workflow_events", job: "job_events" };

// the largest message taken from AWX : an event is a few hundred bytes
const MAX_PAYLOAD = 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------------------------

/**
 * Where a runner's session login and websocket are : beside its API, at the API's root (its
 * path without the version), so a prefix of its own is kept. `/api/v2` gives `/api/login/` and
 * `/api/websocket/` (AWX, Ascender) ; `/api/controller/v2` gives `/api/controller/login/` and
 * `/api/controller/websocket/` (AAP 2.5 and later).
 *
 * Args:
 *   apiUrl (string): the runner's API, its prefix included (https://awx.example.com/api/v2).
 *
 * Returns:
 *   object: { login, socket, origin, root } : the login page, the websocket (ws: or wss:), the
 *     server's origin and the API's root url.
 *
 * Raises:
 *   TypeError: the address is not a url.
 */
export function websocketEndpoints(apiUrl) {
  const url = new URL(String(apiUrl));
  // step 1 : the API's root, its version dropped (/api/v2 -> /api)
  const root = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "").replace(/\/v\d+$/, "");
  // step 2 : the socket on the same server, ws: for http:, wss: for https:
  const scheme = url.protocol === "https:" ? "wss:" : "ws:";
  return {
    login: `${url.origin}${root}/login/`,
    socket: `${scheme}//${url.host}${root}/websocket/`,
    origin: url.origin,
    root: `${url.origin}${root}`,
  };
}

/**
 * Whether two runners are the same AWX account : the same credentials and the same certificate
 * settings, compared as they are in memory (never hashed, never stored). Two runners that are
 * share a socket ; a runner whose credentials changed gets a socket of its own.
 *
 * Args:
 *   a (object): a runner.
 *   b (object): another.
 *
 * Returns:
 *   boolean: true when they are the same account.
 */
export function sameAccount(a, b) {
  const who = (awx) =>
    awx?.use_credentials ? ["user", awx.username || "", awx.password || ""] : ["token", awx?.token || ""];
  const tls = (awx) => [!!awx?.ignore_certs, awx?.ca_bundle || ""];
  const [x, y] = [[...who(a), ...tls(a)], [...who(b), ...tls(b)]];
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// ---------------------------------------------------------------------------------------------
// Who the socket is : a session, or a token with the login page's csrftoken cookie
// ---------------------------------------------------------------------------------------------

/**
 * The cookies of an answer's Set-Cookie headers, by name.
 *
 * Args:
 *   setCookie (string[]|string|undefined): the headers.
 *
 * Returns:
 *   object: name -> value.
 */
export function cookiesOf(setCookie) {
  const jar = {};
  for (const line of [].concat(setCookie || [])) {
    // the cookie itself is the part before the first ';' (its attributes follow)
    const pair = String(line).split(";")[0];
    const at = pair.indexOf("=");
    if (at > 0) jar[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
  }
  return jar;
}

/**
 * A Cookie header of a jar.
 *
 * Args:
 *   jar (object): name -> value.
 *
 * Returns:
 *   string: the header's value.
 */
function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

/**
 * Fetches the csrftoken cookie AWX's login page hands out to anyone. The websocket takes a
 * subscription only with an xrftoken equal to the csrftoken cookie the socket was opened with :
 * a token runner, which has no session, gets one here, and opens its socket with it and its
 * Bearer token (AWX checks the cookie, not where it came from).
 *
 * Args:
 *   awx (object): the runner (its certificate settings).
 *   endpoints (object): its addresses (websocketEndpoints).
 *   config (object): the request's options (sessionLogin's) ; left out, the socket's.
 *
 * Returns:
 *   Promise<object>: the cookies the page set, by name : csrftoken among them.
 *
 * Raises:
 *   Error: AWX did not answer, or gave no csrftoken.
 */
export async function csrfCookie(awx, endpoints, config = undefined) {
  const options = config || { httpsAgent: getHttpsAgent(awx), timeout: WEBSOCKET_TIMING.handshakeMs, maxRedirects: 0, validateStatus: () => true };
  const page = await axios.get(endpoints.login, options);
  const jar = cookiesOf(page.headers?.["set-cookie"]);
  if (!jar.csrftoken) throw new Error(`its login page gave no csrftoken (${page.status})`);
  return jar;
}

/**
 * Logs in to AWX as a browser does : its login page sets the csrftoken cookie, the login form
 * posted with it sets the session cookie (sessionid, awx_sessionid on AWX). The websocket takes
 * both, and the csrftoken again in each subscription (its xrftoken).
 *
 * Args:
 *   awx (object): the runner (use_credentials, username, password, its certificate settings).
 *   endpoints (object): its addresses (websocketEndpoints).
 *
 * Returns:
 *   Promise<object>: the cookies, by name : the session's and csrftoken.
 *
 * Raises:
 *   Error: AWX did not answer, gave no csrftoken, or refused the login (the message never holds
 *     a cookie nor the password).
 */
export async function sessionLogin(awx, endpoints) {
  const config = {
    httpsAgent: getHttpsAgent(awx),
    timeout: WEBSOCKET_TIMING.handshakeMs,
    // the login answers with a redirect to `next` : its cookies are on that answer
    maxRedirects: 0,
    validateStatus: () => true,
  };
  // step 1 : the login page, for the csrftoken the form must send back
  const jar = await csrfCookie(awx, endpoints, config);
  // step 2 : the login form
  const form = new URLSearchParams({ username: awx.username || "", password: awx.password || "", next: `${endpoints.root}/` });
  const res = await axios.post(endpoints.login, form.toString(), {
    ...config,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-CSRFToken": jar.csrftoken,
      Cookie: cookieHeader(jar),
      // Django checks where a form posted over https comes from
      Referer: endpoints.login,
      Origin: endpoints.origin,
    },
  });
  // step 3 : the session's cookie, and the csrftoken the login rotated
  Object.assign(jar, cookiesOf(res.headers?.["set-cookie"]));
  const session = Object.keys(jar).find((name) => /sessionid$/i.test(name));
  if (res.status >= 400 || !session) throw new Error(`the login was refused (${res.status})`);
  return jar;
}

// ---------------------------------------------------------------------------------------------
// A workflow followed on a socket
// ---------------------------------------------------------------------------------------------

/**
 * One tracker's hold on a workflow of a socket : whether the socket follows it now, and a wait
 * that ends early when AWX pushes one of its events.
 */
class Follower {
  /**
   * Args:
   *   channel (Channel): the runner's socket.
   *   id (number): the AWX workflow job, or the AWX job.
   *   group (string): the group its events come on (GROUPS : workflow_events, job_events).
   */
  constructor(channel, id, group = GROUPS.workflow) {
    this.channel = channel;
    this.id = id;
    this.group = group;
    // an event came that no wait has taken yet : the next wait ends at once
    this.pending = false;
    // the wait under way, ended by an event
    this.resolver = null;
    this.released = false;
  }

  /**
   * Whether the socket follows this workflow now : subscribed and confirmed, the socket up (or
   * down for less than AWX_WEBSOCKET_FALLBACK_SECONDS).
   *
   * Returns:
   *   boolean: true when it does ; false : the tracker polls.
   */
  live() {
    return !this.released && this.channel.follows(this.id);
  }

  /**
   * An event of this workflow came : the wait under way ends, or the next one at once.
   *
   * Returns:
   *   void
   */
  wake() {
    this.pending = true;
    if (this.resolver) this.resolver(true);
  }

  /**
   * Waits until an event of this workflow comes, at most `ms`.
   *
   * Args:
   *   ms (number): the longest wait.
   *
   * Returns:
   *   Promise<boolean>: true when an event ended it (or one came before it began), false after
   *     `ms`.
   */
  wait(ms) {
    if (this.pending) {
      this.pending = false;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.resolver = null;
        resolve(false);
      }, ms);
      this.resolver = (woken) => {
        clearTimeout(timer);
        this.resolver = null;
        // the event is taken by this wait
        if (woken) this.pending = false;
        resolve(woken);
      };
    });
  }

  /**
   * Lets the events AWX pushes together come before the read : waits `ms`, then takes the ones
   * that came meanwhile, the read about to follow showing them all.
   *
   * Args:
   *   ms (number): the wait.
   *
   * Returns:
   *   Promise<void>
   */
  async settle(ms) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    this.pending = false;
  }

  /**
   * The tracker is done with the workflow : the socket no longer subscribes to it, and closes
   * once it follows none.
   *
   * Returns:
   *   void
   */
  release() {
    if (this.released) return;
    this.released = true;
    if (this.resolver) this.resolver(false);
    this.channel.remove(this);
  }
}

// ---------------------------------------------------------------------------------------------
// A runner's socket
// ---------------------------------------------------------------------------------------------

// the sockets open or opening, by their key (the socket's address and a number)
const channels = new Map();
let nextChannel = 1;

/**
 * The websocket of one runner (one AWX account), shared by every workflow followed on it :
 * logs in, opens, subscribes to their workflow_events, wakes their trackers, reconnects with a
 * backoff, and says once each way when its workflows go from polling to the socket and back.
 */
class Channel {
  /**
   * Args:
   *   key (string): its key in channels.
   *   awx (object): the runner.
   *   endpoints (object): its addresses (websocketEndpoints).
   */
  constructor(key, awx, endpoints) {
    this.key = key;
    this.awx = awx;
    this.endpoints = endpoints;
    // the trackers, by workflow job id
    this.tracked = new Map();
    // the workflows AWX confirmed (its groups_current), and the ones it refused one by one
    this.confirmed = new Set();
    this.denied = new Set();
    // starting (never subscribed yet), socket (its workflows followed on it) or polling
    this.mode = "starting";
    this.ws = null;
    this.connecting = false;
    this.welcomed = false;
    this.csrftoken = null;
    // the failures in a row, for the wait before the next connection
    this.attempt = 0;
    // why the socket closed, when it is known before its close (a refusal)
    this.failure = null;
    this.retryTimer = null;
    this.fallbackTimer = null;
    this.pingTimer = null;
    this.subscribeQueued = false;
    this.closed = false;
  }

  /**
   * The runner's name, as the log shows it.
   *
   * Returns:
   *   string: the words.
   */
  label() {
    return `AWX runner '${this.awx?.name || this.endpoints.origin}'`;
  }

  /**
   * Whether the socket follows a workflow now.
   *
   * Args:
   *   id (number): the AWX workflow job.
   *
   * Returns:
   *   boolean: true when subscribed, confirmed and not fallen back to polling.
   */
  follows(id) {
    return this.mode === "socket" && this.confirmed.has(id) && !this.denied.has(id);
  }

  /**
   * The workflows or jobs to subscribe to on a group : every one followed, but the ones AWX
   * refused. AWX's job ids are unique whatever the kind, so one map holds both.
   *
   * Args:
   *   group (string): workflow_events or job_events ; left out, every one.
   *
   * Returns:
   *   number[]: their ids, sorted.
   */
  ids(group = undefined) {
    return [...this.tracked.keys()]
      .filter((id) => !this.denied.has(id) && (!group || this.groupOf(id) === group))
      .sort((a, b) => a - b);
  }

  /**
   * The group a followed id's events come on : its followers'.
   *
   * Args:
   *   id (number): the AWX workflow job or job.
   *
   * Returns:
   *   string: workflow_events or job_events.
   */
  groupOf(id) {
    const [first] = this.tracked.get(id) || [];
    return first?.group || GROUPS.workflow;
  }

  /**
   * A tracker follows a workflow : subscribed to on the open socket, or the socket opened.
   *
   * Args:
   *   follower (Follower): the tracker's hold.
   *
   * Returns:
   *   void
   */
  add(follower) {
    if (!this.tracked.has(follower.id)) this.tracked.set(follower.id, new Set());
    this.tracked.get(follower.id).add(follower);
    // step 1 : no socket, none opening, none waiting to : open one
    if (!this.ws && !this.connecting && !this.retryTimer) {
      this.connect();
      return;
    }
    // step 2 : the subscription again, with this workflow
    this.queueSubscribe();
  }

  /**
   * A tracker is done : the subscription again without its workflow, or the socket closed when
   * it was the last one.
   *
   * Args:
   *   follower (Follower): the tracker's hold.
   *
   * Returns:
   *   void
   */
  remove(follower) {
    const set = this.tracked.get(follower.id);
    if (set) {
      set.delete(follower);
      if (!set.size) {
        this.tracked.delete(follower.id);
        this.confirmed.delete(follower.id);
        this.denied.delete(follower.id);
      }
    }
    if (!this.tracked.size) {
      this.shutdown();
      return;
    }
    this.queueSubscribe();
  }

  /**
   * Sends the subscription once the current turn is over : several workflows added or removed
   * at once send one.
   *
   * Returns:
   *   void
   */
  queueSubscribe() {
    if (this.subscribeQueued) return;
    this.subscribeQueued = true;
    setImmediate(() => {
      this.subscribeQueued = false;
      this.subscribe();
    });
  }

  /**
   * Sends the whole subscription : a groups message replaces the one before, so it names every
   * workflow followed. Only on a socket AWX has welcomed.
   *
   * Returns:
   *   void
   */
  subscribe() {
    if (this.closed || !this.welcomed || this.ws?.readyState !== WebSocket.OPEN) return;
    // its nodes' changes (workflow_events), and every job's status (jobs status_changed : the
    // workflow's own end is pushed only there ; the ones of no followed workflow are dropped)
    const message = { groups: { workflow_events: this.ids(GROUPS.workflow), jobs: ["status_changed"] } };
    // the single jobs followed, their output's events (job_events) ; none, the key is left out
    const jobs = this.ids(GROUPS.job);
    if (jobs.length) message.groups.job_events = jobs;
    // the csrftoken cookie the socket was opened with, a session's or a token runner's
    if (this.csrftoken) message.xrftoken = this.csrftoken;
    this.ws.send(JSON.stringify(message));
  }

  /**
   * Logs in (a runner with a user and password) and opens the socket. A failure is said
   * (failed) and the next attempt planned.
   *
   * Returns:
   *   Promise<void>
   */
  async connect() {
    this.connecting = true;
    this.retryTimer = null;
    this.failure = null;
    let headers;
    try {
      // step 1 : who the socket is : a session, or the token with the csrftoken cookie of the
      // login page (its subscriptions need that cookie's value as their xrftoken)
      headers = { Origin: this.endpoints.origin };
      this.csrftoken = null;
      const jar = this.awx?.use_credentials ? await sessionLogin(this.awx, this.endpoints) : await csrfCookie(this.awx, this.endpoints);
      this.csrftoken = jar.csrftoken;
      headers.Cookie = cookieHeader(jar);
      if (!this.awx?.use_credentials) headers.Authorization = `Bearer ${this.awx?.token || ""}`;
    } catch (e) {
      this.connecting = false;
      if (!this.closed) this.failed(`could not log in at ${this.endpoints.login}: ${e.message}`);
      return;
    }
    // released while it logged in : nothing to open
    if (this.closed) {
      this.connecting = false;
      return;
    }
    // step 2 : the socket
    let ws;
    try {
      ws = new WebSocket(this.endpoints.socket, {
        headers,
        maxPayload: MAX_PAYLOAD,
        handshakeTimeout: WEBSOCKET_TIMING.handshakeMs,
        agent: this.endpoints.socket.startsWith("wss:") ? getHttpsAgent(this.awx) : undefined,
      });
    } catch (e) {
      this.connecting = false;
      this.failed(`could not open ${this.endpoints.socket}: ${e.message}`);
      return;
    }
    this.ws = ws;
    this.connecting = false;
    this.welcomed = false;
    // first confirmation on this socket : every workflow is read once (events missed while it
    // was down)
    let confirmedOnce = false;
    let alive = true;
    ws.on("open", () => {
      // a ping now and then : a socket that answers none is closed, and opened again
      this.pingTimer = setInterval(() => {
        if (!alive) {
          this.failure ||= { reason: "answered no ping" };
          ws.terminate();
          return;
        }
        alive = false;
        try {
          ws.ping();
        } catch {
          // closing already : its close says why
        }
      }, WEBSOCKET_TIMING.pingMs);
      this.pingTimer.unref?.();
    });
    ws.on("pong", () => {
      alive = true;
    });
    ws.on("message", (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      // AWX's welcome : the user it took the session for
      if (msg.accept === true) {
        this.welcomed = true;
        this.subscribe();
        return;
      }
      // the subscription, as AWX holds it now
      if (Array.isArray(msg.groups_current)) {
        this.confirmed = new Set(
          msg.groups_current.map((g) => /^(?:workflow|job)_events-(\d+)$/.exec(String(g))).filter(Boolean).map((m) => Number(m[1]))
        );
        this.toSocket();
        if (!confirmedOnce) {
          confirmedOnce = true;
          this.wakeAll();
        }
        return;
      }
      if (msg.error) {
        this.refused(String(msg.error), ws);
        return;
      }
      // a node of a followed workflow changed : its tracker reads now
      if (msg.group_name === "workflow_events") this.wake(Number(msg.workflow_job_id));
      // a line of a followed job's output
      else if (msg.group_name === "job_events") this.wake(Number(msg.job));
      // a job's status : a followed workflow's own (its start, its end), the others dropped
      else if (msg.group_name === "jobs") this.wake(Number(msg.unified_job_id));
    });
    ws.on("unexpected-response", (req, res) => {
      this.failure ||= { reason: `answered ${res.statusCode}` };
      res.resume();
      // listening to this event takes the abort of the handshake over from ws
      ws.terminate();
    });
    ws.on("error", (e) => {
      this.failure ||= { reason: e.message };
    });
    ws.on("close", (code) => {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (this.ws === ws) this.ws = null;
      // whether AWX took the login, before it is forgotten with the socket
      const welcomed = this.welcomed;
      this.welcomed = false;
      if (this.closed) return;
      const failure = this.failure || { reason: welcomed ? `closed (${code})` : `closed before it took the login (${code})` };
      this.failure = null;
      this.failed(failure.reason, failure.refused);
    });
  }

  /**
   * AWX refused something : one workflow (it is then polled, the others go on), or the whole
   * subscription (the socket is closed, its workflows polled, and tried again later).
   *
   * Args:
   *   text (string): AWX's error.
   *   ws (WebSocket): the socket it came on.
   *
   * Returns:
   *   void
   */
  refused(text, ws) {
    const one = /for resource id (\d+)/.exec(text);
    if (one) {
      const id = Number(one[1]);
      if (!this.denied.has(id)) logger.warning(`${this.label()}: AWX refused the websocket for workflow job ${id} (${text}): it is polled`);
      this.denied.add(id);
      this.confirmed.delete(id);
      return;
    }
    this.failure = { reason: `refused the subscription (${text})`, refused: true };
    ws.terminate();
  }

  /**
   * The socket is down, or could not open : its workflows fall back to polling (at once on a
   * refusal or before it ever followed one, after AWX_WEBSOCKET_FALLBACK_SECONDS otherwise),
   * and the next attempt is planned.
   *
   * Args:
   *   reason (string): why, as the log says it (no secret).
   *   refused (boolean): AWX refused the subscription : tried again only after a long wait.
   *
   * Returns:
   *   void
   */
  failed(reason, refused = false) {
    if (this.closed) return;
    // step 1 : polling again, at once or once the socket stayed down too long
    if (this.mode !== "socket" || refused) {
      this.toPolling(reason);
    } else if (!this.fallbackTimer) {
      logger.debug(`${this.label()}: the AWX websocket ${reason}: reconnecting`);
      this.fallbackTimer = setTimeout(() => {
        this.fallbackTimer = null;
        this.toPolling(`${reason}, and stayed down for ${appConfig.awxWebsocketFallbackSeconds}s`);
      }, appConfig.awxWebsocketFallbackSeconds * 1000);
      this.fallbackTimer.unref?.();
    }
    // step 2 : the next attempt
    const retry = WEBSOCKET_TIMING.retryMs;
    const wait = refused ? WEBSOCKET_TIMING.refusedMs : retry[Math.min(this.attempt, retry.length - 1)];
    this.attempt++;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), wait);
    this.retryTimer.unref?.();
  }

  /**
   * The workflows are polled : said once, when they were not already.
   *
   * Args:
   *   reason (string): why.
   *
   * Returns:
   *   void
   */
  toPolling(reason) {
    clearTimeout(this.fallbackTimer);
    this.fallbackTimer = null;
    this.confirmed.clear();
    if (this.mode === "polling") {
      logger.debug(`${this.label()}: the AWX websocket ${reason}`);
      return;
    }
    this.mode = "polling";
    logger.warning(`${this.label()}: the AWX websocket ${reason}: its workflows are polled`);
    // a tracker waiting long on the socket polls now
    this.wakeAll();
  }

  /**
   * The workflows are followed on the socket : said once, when they were polled before.
   *
   * Returns:
   *   void
   */
  toSocket() {
    clearTimeout(this.fallbackTimer);
    this.fallbackTimer = null;
    this.attempt = 0;
    if (this.mode === "socket") return;
    this.mode = "socket";
    logger.info(`${this.label()}: its workflows are followed through the AWX websocket ${this.endpoints.socket}`);
  }

  /**
   * Wakes the trackers of a workflow.
   *
   * Args:
   *   id (number): the AWX workflow job.
   *
   * Returns:
   *   void
   */
  wake(id) {
    for (const f of this.tracked.get(id) || []) f.wake();
  }

  /**
   * Wakes every tracker of this socket.
   *
   * Returns:
   *   void
   */
  wakeAll() {
    for (const id of this.tracked.keys()) this.wake(id);
  }

  /**
   * No workflow left : the socket closed, nothing planned any more, and forgotten.
   *
   * Returns:
   *   void
   */
  shutdown() {
    this.closed = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.fallbackTimer);
    clearInterval(this.pingTimer);
    this.retryTimer = this.fallbackTimer = this.pingTimer = null;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        this.ws.terminate();
      }
      this.ws = null;
    }
    if (channels.get(this.key) === this) channels.delete(this.key);
    logger.debug(`${this.label()}: no workflow left to follow, the AWX websocket is closed`);
  }
}

// ---------------------------------------------------------------------------------------------
// What the tracker uses
// ---------------------------------------------------------------------------------------------

/**
 * Follows a workflow job on its runner's websocket, when AWX_WEBSOCKET is on : the runner's
 * socket opened (or the one open taken), the workflow subscribed to.
 *
 * Args:
 *   awx (object): the runner.
 *   apiUrl (string): its API, its prefix included (uri + apiPrefix).
 *   awxJobId (number): the AWX workflow job, or the AWX job.
 *   group (string): the group its events come on (GROUPS).
 *
 * Returns:
 *   Follower|null: the tracker's hold (live, wait, release) ; null when AWX_WEBSOCKET is off or
 *     the runner's address is not a url : the tracker polls.
 */
function follow(awx, apiUrl, awxJobId, group) {
  if (!appConfig.awxWebsocket) return null;
  const id = Number(awxJobId);
  if (!awx || !Number.isFinite(id) || id <= 0) return null;
  let endpoints;
  try {
    endpoints = websocketEndpoints(apiUrl);
  } catch (e) {
    logger.debug(`AWX websocket : ${awx?.name || "a runner"} has no url for it (${e.message}): polled`);
    return null;
  }
  // the socket of the same address and account (sameAccount), or a new one
  let channel = [...channels.values()].find((c) => c.endpoints.socket === endpoints.socket && sameAccount(c.awx, awx));
  if (!channel) {
    const key = `${endpoints.socket}#${nextChannel++}`;
    channel = new Channel(key, awx, endpoints);
    channels.set(key, channel);
  }
  const follower = new Follower(channel, id, group);
  channel.add(follower);
  return follower;
}


/**
 * Follows an AWX workflow job on its runner's websocket : its nodes' changes and its own end
 * wake its tracker.
 *
 * Args:
 *   awx (object): the runner.
 *   apiUrl (string): its API, its prefix included (uri + apiPrefix).
 *   workflowJobId (number): the AWX workflow job.
 *
 * Returns:
 *   Follower|null: the tracker's hold ; null : the tracker polls.
 */
export function followWorkflow(awx, apiUrl, workflowJobId) {
  return follow(awx, apiUrl, workflowJobId, GROUPS.workflow);
}

/**
 * Follows a single AWX job on its runner's websocket : each event of its output and its end
 * wake its tracker.
 *
 * Args:
 *   awx (object): the runner.
 *   apiUrl (string): its API, its prefix included (uri + apiPrefix).
 *   jobId (number): the AWX job.
 *
 * Returns:
 *   Follower|null: the tracker's hold ; null : the tracker polls.
 */
export function followJob(awx, apiUrl, jobId) {
  return follow(awx, apiUrl, jobId, GROUPS.job);
}

/**
 * Closes every socket : the tests between two cases.
 *
 * Returns:
 *   void
 */
export function closeAllChannels() {
  for (const channel of [...channels.values()]) channel.shutdown();
}

/**
 * The sockets open or opening : the tests.
 *
 * Returns:
 *   number: how many.
 */
export function openChannels() {
  return channels.size;
}
