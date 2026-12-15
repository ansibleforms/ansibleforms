// AWX workflows followed through the AWX websocket (#1612) : a fake AWX speaking its protocol
// (the session login, the welcome, groups_current, "access denied to channel", the pushed
// workflow_events), the socket's subscriptions as workflows come and go, an event waking the
// tracker, the fallback to polling when the socket is refused or down, the reconnect, and no
// socket at all with the setting off.
import { test, describe, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import http from "http";
import { WebSocketServer } from "ws";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const { default: Job } = await import("../src/models/job.model.js");
const { Awx, workflowPollMax } = await import("../src/runners/awx/api.js");
const ws = await import("../src/runners/awx/websocket.js");
const { default: appConfig, awxWebsocketOn, awxWebsocketFallbackSeconds } = await import("../config/app.config.js");

const { followWorkflow, followJob, websocketEndpoints, cookiesOf, sameAccount, closeAllChannels, openChannels, WEBSOCKET_TIMING } = ws;

// ---------------------------------------------------------------------------------------------
// The job's side : stubbed, the tracker's writes kept
// ---------------------------------------------------------------------------------------------

let ended = null;
let outputs = [];
Job.printJobOutput = async (data) => {
  outputs.push(data);
};
Job.update = async () => {};
Job.endJobStatus = async (jobid, counter, type, status, message) => {
  ended = { status, message };
};
Job.isAbortRequested = async () => false;
Job.resetAbortRequested = async () => {};
Job.followedElsewhere = async () => fake.takenOver;
Job.replaceTrackedOutput = async () => {};
// a node's output : not what is tested here
Awx.finalJobRead = async (awx, jobid, job) => ({ job, output: `output of ${job?.id}` });
Awx.storeNodeEvents = async () => {};

// ---------------------------------------------------------------------------------------------
// The fake AWX : its REST API, its login and its websocket
// ---------------------------------------------------------------------------------------------

const USER = "afuser";
const PASSWORD = "s3cret";
let fake;

/**
 * Resets the fake AWX.
 *
 * Returns:
 *   void
 */
function resetFake() {
  fake = {
    // the websocket : refused (as down) while true
    down: false,
    // the csrftoken the login sets ; a subscription must carry it
    csrf: "csrf-after-login",
    // the workflows a subscription is refused for, one by one
    deny: new Set(),
    // the subscriptions received, the upgrades and their headers
    subscriptions: [],
    upgrades: [],
    logins: 0,
    // the workflow job 1 : polls of it, its node's status, whether it ended
    polls: 0,
    nodeStatus: "running",
    finished: false,
    takenOver: false,
    // the socket holds another csrftoken than the one subscriptions carry (a stale session)
    xrfMismatch: false,
    // the single job 2 : reads of it, its output so far, whether it ended
    jobReads: 0,
    jobOutput: "PLAY [x]",
    jobFinished: false,
  };
}
resetFake();

/**
 * Answers JSON.
 *
 * Args:
 *   res (http.ServerResponse): the answer.
 *   code (number): its status.
 *   data (object): its body.
 *   headers (object): more headers.
 *
 * Returns:
 *   void
 */
function json(res, code, data, headers = {}) {
  res.writeHead(code, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(data));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;
  // the session login : the page sets csrftoken, the form the session
  if (path === "/api/login/" && req.method === "GET") {
    res.writeHead(200, { "Set-Cookie": ["csrftoken=csrf-before-login; Path=/; SameSite=Lax; Secure"], "Content-Type": "text/html" });
    res.end("<form></form>");
    return;
  }
  if (path === "/api/login/" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const form = new URLSearchParams(body);
      const csrfOk = req.headers["x-csrftoken"] === "csrf-before-login" && /csrftoken=csrf-before-login/.test(req.headers.cookie || "");
      if (!csrfOk || form.get("username") !== USER || form.get("password") !== PASSWORD) {
        res.writeHead(401, { "Content-Type": "text/html" });
        res.end("bad login");
        return;
      }
      fake.logins++;
      res.writeHead(302, {
        Location: form.get("next") || "/api/",
        "Set-Cookie": [`csrftoken=${fake.csrf}; Path=/; Secure`, "awx_sessionid=session-1; Path=/; HttpOnly; Secure"],
      });
      res.end();
    });
    return;
  }
  // the single job 2 : its record, its output, its events (none)
  if (path === "/api/v2/jobs/2/") {
    fake.jobReads++;
    json(res, 200, {
      id: 2,
      type: "job",
      name: "jt",
      url: "/api/v2/jobs/2/",
      status: fake.jobFinished ? "successful" : "running",
      finished: fake.jobFinished ? "2026-12-15T10:00:00Z" : null,
      related: { stdout: "/api/v2/jobs/2/stdout/", job_events: "/api/v2/jobs/2/job_events/" },
    });
    return;
  }
  if (path === "/api/v2/jobs/2/stdout/") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(fake.jobOutput);
    return;
  }
  if (path === "/api/v2/jobs/2/job_events/") {
    json(res, 200, { count: 0, next: null, results: [] });
    return;
  }
  // the workflow job 1 and its one node
  if (path === "/api/v2/workflow_jobs/1/") {
    fake.polls++;
    json(res, 200, {
      id: 1,
      type: "workflow_job",
      name: "wf",
      url: "/api/v2/workflow_jobs/1/",
      status: fake.finished ? "successful" : "running",
      finished: fake.finished ? "2026-12-15T10:00:00Z" : null,
      related: { workflow_nodes: "/api/v2/workflow_jobs/1/workflow_nodes/" },
    });
    return;
  }
  if (path === "/api/v2/workflow_jobs/1/workflow_nodes/") {
    json(res, 200, {
      count: 1,
      next: null,
      results: [
        {
          id: 10,
          job: 101,
          related: { job: "/api/v2/jobs/101/" },
          summary_fields: { job: { id: 101, name: "node", type: "job", status: fake.nodeStatus, elapsed: 0 }, unified_job_template: { name: "node", unified_job_type: "job" } },
          success_nodes: [],
          failure_nodes: [],
          always_nodes: [],
          do_not_run: false,
        },
      ],
    });
    return;
  }
  if (path === "/api/v2/unified_jobs/") {
    json(res, 200, { count: 1, next: null, results: [{ id: 101, started: "2026-12-15T09:59:00Z" }] });
    return;
  }
  if (path === "/api/v2/jobs/101/") {
    json(res, 200, { id: 101, type: "job", url: path, status: fake.nodeStatus });
    return;
  }
  json(res, 404, { detail: "not found" });
});

// the websocket, as AWX's EventConsumer speaks it
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const path = new URL(req.url, "http://localhost").pathname;
  fake.upgrades.push({ path, headers: req.headers });
  if (fake.down || path !== "/api/websocket/") {
    socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (client) => wss.emit("connection", client, req));
});
wss.on("connection", (client, req) => {
  const cookies = cookiesOf(String(req.headers.cookie || "").split(/;\s*/));
  const bearer = /^Bearer /.test(req.headers.authorization || "");
  // a session, or a token (with a csrftoken cookie, its subscription is taken too)
  if (!cookies.awx_sessionid && !bearer) {
    client.close();
    return;
  }
  client.send(JSON.stringify({ accept: true, user: 1 }));
  let current = new Set();
  client.on("message", (data) => {
    const msg = JSON.parse(String(data));
    fake.subscriptions.push(msg);
    // the xrftoken must be the csrftoken cookie the socket was opened with
    const expected = fake.xrfMismatch ? "another-token" : cookies.csrftoken;
    if (!msg.xrftoken || msg.xrftoken !== expected) {
      client.send(JSON.stringify({ error: "access denied to channel" }));
      return;
    }
    const next = new Set();
    for (const id of [...(msg.groups?.workflow_events || []), ...(msg.groups?.job_events || [])]) {
      if (fake.deny.has(id)) {
        client.send(JSON.stringify({ error: `access denied to channel workflow_events for resource id ${id}` }));
        continue;
      }
      next.add(`${(msg.groups?.job_events || []).includes(id) ? "job" : "workflow"}_events-${id}`);
    }
    const left = [...current].filter((g) => !next.has(g));
    const joined = [...next].filter((g) => !current.has(g));
    current = next;
    client.send(JSON.stringify({ groups_current: [...next], groups_left: left, groups_joined: joined }));
  });
});

/**
 * Pushes a workflow event to every socket, as AWX does when a node of the workflow changes.
 *
 * Args:
 *   workflowJobId (number): the workflow job.
 *   status (string): the node job's new status.
 *
 * Returns:
 *   void
 */
function push(workflowJobId, status = "successful") {
  for (const c of wss.clients) {
    c.send(JSON.stringify({ unified_job_id: 101, status, workflow_job_id: workflowJobId, workflow_node_id: 10, group_name: "workflow_events", type: "job" }));
  }
}

/**
 * Pushes a job's status to every socket, as AWX does on its jobs status_changed group for every
 * job (a workflow's own end among them).
 *
 * Args:
 *   jobId (number): the job (a workflow job's id for its own status).
 *   status (string): its new status.
 *
 * Returns:
 *   void
 */
function pushStatus(jobId, status = "successful") {
  for (const c of wss.clients) {
    c.send(JSON.stringify({ unified_job_id: jobId, status, group_name: "jobs", type: "workflow_job" }));
  }
}

/**
 * Pushes a line of a single job's output to every socket, as AWX does on its job_events group.
 *
 * Args:
 *   jobId (number): the job.
 *   counter (number): the event's counter.
 *
 * Returns:
 *   void
 */
function pushLine(jobId, counter) {
  for (const c of wss.clients) {
    c.send(JSON.stringify({ id: 1000 + counter, job: jobId, counter, stdout: `line ${counter}`, group_name: "job_events" }));
  }
}

/**
 * Waits until a condition holds.
 *
 * Args:
 *   check (function): the condition.
 *   ms (number): the longest wait.
 *
 * Returns:
 *   Promise<void>
 *
 * Raises:
 *   Error: it did not hold in time.
 */
async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${check}`);
}

let base;
let credsRunner;
let tokenRunner;
const saved = { ...WEBSOCKET_TIMING };
const savedConfig = {};

beforeAll(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  credsRunner = { name: "awx-creds", type: "awx", uri: base, use_credentials: true, username: USER, password: PASSWORD };
  tokenRunner = { name: "awx-token", type: "awx", uri: base, token: "tok" };
  for (const k of ["awxWebsocket", "awxWebsocketFallbackSeconds", "awxWorkflowPollMaxSeconds"]) savedConfig[k] = appConfig[k];
});
afterAll(() => {
  closeAllChannels();
  for (const c of wss.clients) c.terminate();
  server.closeAllConnections();
  server.close();
  Object.assign(appConfig, savedConfig);
});
beforeEach(() => {
  resetFake();
  ended = null;
  outputs = [];
  appConfig.awxWebsocket = true;
  appConfig.awxWebsocketFallbackSeconds = 30;
  appConfig.awxWorkflowPollMaxSeconds = 15;
  Object.assign(WEBSOCKET_TIMING, { retryMs: [100], refusedMs: 300, pingMs: 30000, handshakeMs: 2000, safetySeconds: 60, settleMs: 50, jobSettleMs: 50 });
});
afterEach(() => {
  closeAllChannels();
  for (const c of wss.clients) c.terminate();
  Object.assign(WEBSOCKET_TIMING, saved);
});

const api = () => `${base}/api/v2`;

// ---------------------------------------------------------------------------------------------
// The pure parts
// ---------------------------------------------------------------------------------------------

describe("the addresses and the settings", () => {
  test("the login and the socket sit at the API's root, its prefix kept", () => {
    expect(websocketEndpoints("https://awx.example.com/api/v2")).toEqual({
      login: "https://awx.example.com/api/login/",
      socket: "wss://awx.example.com/api/websocket/",
      origin: "https://awx.example.com",
      root: "https://awx.example.com/api",
    });
    expect(websocketEndpoints("https://aap.example.com/api/controller/v2/").socket).toBe("wss://aap.example.com/api/controller/websocket/");
    expect(websocketEndpoints("http://awx:8052//api/v2").login).toBe("http://awx:8052/api/login/");
    expect(() => websocketEndpoints("not a url")).toThrow();
  });
  test("the cookies of an answer, and which runners are the same account", () => {
    expect(cookiesOf(["csrftoken=abc; Path=/", "awx_sessionid=xyz; HttpOnly"])).toEqual({ csrftoken: "abc", awx_sessionid: "xyz" });
    expect(cookiesOf(undefined)).toEqual({});
    expect(sameAccount(credsRunner, { ...credsRunner, name: "other name" })).toBe(true);
    expect(sameAccount(credsRunner, { ...credsRunner, password: "other" })).toBe(false);
    expect(sameAccount(credsRunner, { ...credsRunner, ignore_certs: true })).toBe(false);
    expect(sameAccount(credsRunner, tokenRunner)).toBe(false);
  });

  test("two runners of one account share a socket ; changed credentials get their own", async () => {
    const a = followWorkflow(credsRunner, api(), 11);
    const b = followWorkflow({ ...credsRunner, name: "same account" }, api(), 12);
    await until(() => a.live() && b.live());
    expect(openChannels()).toBe(1);
    const c = followWorkflow({ ...credsRunner, password: "changed" }, api(), 13);
    expect(openChannels()).toBe(2);
    a.release();
    b.release();
    c.release();
    expect(openChannels()).toBe(0);
  });
  test("AWX_WEBSOCKET is off unless 1, true or yes ; the fallback 30 s, 0 to 600", () => {
    expect(awxWebsocketOn(undefined)).toBe(false);
    expect(awxWebsocketOn("0")).toBe(false);
    expect(awxWebsocketOn("1")).toBe(true);
    expect(awxWebsocketOn(" TRUE ")).toBe(true);
    expect(awxWebsocketFallbackSeconds(undefined)).toBe(30);
    expect(awxWebsocketFallbackSeconds("abc")).toBe(30);
    expect(awxWebsocketFallbackSeconds("-5")).toBe(0);
    expect(awxWebsocketFallbackSeconds("9999")).toBe(600);
  });
  test("the longest wait grows to the safety wait only while the socket follows the workflow", () => {
    expect(workflowPollMax(false, 15, 60)).toBe(15);
    expect(workflowPollMax(true, 15, 60)).toBe(60);
    expect(workflowPollMax(true, 120, 60)).toBe(120);
  });
});

// ---------------------------------------------------------------------------------------------
// The socket
// ---------------------------------------------------------------------------------------------

describe("the AWX websocket", () => {
  test("off : no socket at all", async () => {
    appConfig.awxWebsocket = false;
    expect(followWorkflow(credsRunner, api(), 11)).toBeNull();
    expect(openChannels()).toBe(0);
    await new Promise((r) => setTimeout(r, 100));
    expect(fake.upgrades).toHaveLength(0);
    expect(fake.logins).toBe(0);
  });

  test("logs in, then subscribes with the session's csrftoken", async () => {
    const f = followWorkflow(credsRunner, api(), 11);
    await until(() => f.live());
    expect(fake.logins).toBe(1);
    // the upgrade carries the session, never the password
    const up = fake.upgrades[0];
    expect(up.path).toBe("/api/websocket/");
    expect(up.headers.cookie).toMatch(/awx_sessionid=session-1/);
    expect(up.headers.cookie).toMatch(/csrftoken=csrf-after-login/);
    expect(JSON.stringify(up.headers)).not.toContain(PASSWORD);
    expect(fake.subscriptions[0]).toEqual({ xrftoken: "csrf-after-login", groups: { workflow_events: [11], jobs: ["status_changed"] } });
    f.release();
    expect(openChannels()).toBe(0);
  });

  test("one socket per runner, subscribed again as workflows come and go, closed after the last", async () => {
    const a = followWorkflow(credsRunner, api(), 11);
    await until(() => a.live());
    const b = followWorkflow(credsRunner, api(), 12);
    await until(() => b.live());
    expect(openChannels()).toBe(1);
    expect(fake.upgrades).toHaveLength(1);
    expect(fake.subscriptions.at(-1).groups).toEqual({ workflow_events: [11, 12], jobs: ["status_changed"] });
    a.release();
    await until(() => fake.subscriptions.at(-1).groups.workflow_events.length === 1);
    expect(fake.subscriptions.at(-1).groups).toEqual({ workflow_events: [12], jobs: ["status_changed"] });
    expect(b.live()).toBe(true);
    expect(a.live()).toBe(false);
    b.release();
    expect(openChannels()).toBe(0);
    await until(() => wss.clients.size === 0);
  });

  test("an event wakes its workflow's wait, not another's", async () => {
    const a = followWorkflow(credsRunner, api(), 11);
    const b = followWorkflow(credsRunner, api(), 12);
    await until(() => a.live() && b.live());
    // the first confirmation wakes them all once (events missed before it) : taken here
    await a.wait(10);
    await b.wait(10);
    const started = Date.now();
    const waitA = a.wait(5000);
    const waitB = b.wait(300);
    push(11);
    expect(await waitA).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await waitB).toBe(false);
    // a job's status : its workflow's own wakes it, another job's none
    const waitC = a.wait(300);
    pushStatus(999);
    expect(await waitC).toBe(false);
    const waitD = a.wait(5000);
    pushStatus(11);
    expect(await waitD).toBe(true);
    // an event before the wait : the next wait ends at once
    push(12);
    await new Promise((r) => setTimeout(r, 100));
    expect(await b.wait(5000)).toBe(true);
    a.release();
    b.release();
  });

  test("a token runner is followed : its token and the login page's csrftoken, no login", async () => {
    const f = followWorkflow(tokenRunner, api(), 11);
    await until(() => f.live());
    expect(fake.upgrades[0].headers.authorization).toBe("Bearer tok");
    expect(fake.upgrades[0].headers.cookie).toMatch(/csrftoken=/);
    expect(fake.subscriptions[0].xrftoken).toBeTruthy();
    expect(fake.logins).toBe(0);
    f.release();
  });

  test("a token runner whose csrftoken AWX refuses is polled, tried again later", async () => {
    fake.xrfMismatch = true;
    const f = followWorkflow(tokenRunner, api(), 11);
    await until(() => fake.subscriptions.length >= 1);
    expect(f.live()).toBe(false);
    // refusedMs later : a new socket, and once AWX takes it, followed
    fake.xrfMismatch = false;
    await until(() => f.live(), 3000);
    expect(fake.upgrades.length).toBeGreaterThanOrEqual(2);
    f.release();
  });

  test("a wrong xrftoken is refused : polled at once, logged in again later", async () => {
    fake.xrfMismatch = true;
    const f = followWorkflow(credsRunner, api(), 11);
    await until(() => fake.subscriptions.length >= 1);
    expect(f.live()).toBe(false);
    // the refusal closes the socket ; refusedMs later a new login, and once AWX takes it, followed
    fake.xrfMismatch = false;
    await until(() => f.live(), 3000);
    expect(fake.logins).toBe(2);
    f.release();
  });

  test("a workflow AWX denies is polled alone, the others followed", async () => {
    fake.deny.add(12);
    const a = followWorkflow(credsRunner, api(), 11);
    const b = followWorkflow(credsRunner, api(), 12);
    await until(() => a.live());
    expect(b.live()).toBe(false);
    // the denied one is not asked for again
    const c = followWorkflow(credsRunner, api(), 13);
    await until(() => c.live());
    expect(fake.subscriptions.at(-1).groups).toEqual({ workflow_events: [11, 13], jobs: ["status_changed"] });
    a.release();
    b.release();
    c.release();
  });

  test("down longer than the fallback seconds : polled ; back : followed again, woken", async () => {
    appConfig.awxWebsocketFallbackSeconds = 1;
    const f = followWorkflow(credsRunner, api(), 11);
    await until(() => f.live());
    await f.wait(10);
    // AWX goes away : still followed for the fallback seconds, polled after them
    fake.down = true;
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => setTimeout(r, 300));
    expect(f.live()).toBe(true);
    const woken = f.wait(5000);
    await until(() => !f.live(), 3000);
    // the switch wakes a tracker waiting long on the socket : it polls now
    expect(await woken).toBe(true);
    // AWX is back : a new login, a new socket, the workflow subscribed again and read once
    const logins = fake.logins;
    fake.down = false;
    await until(() => f.live(), 3000);
    expect(fake.logins).toBeGreaterThan(logins);
    expect(fake.subscriptions.at(-1).groups).toEqual({ workflow_events: [11], jobs: ["status_changed"] });
    expect(await f.wait(10)).toBe(true);
    f.release();
  });

  test("a short drop is ridden out : still followed, reconnected", async () => {
    const f = followWorkflow(credsRunner, api(), 11);
    await until(() => f.live());
    const upgrades = fake.upgrades.length;
    for (const c of wss.clients) c.terminate();
    await until(() => fake.upgrades.length > upgrades && wss.clients.size === 1, 3000);
    await until(() => f.live());
    expect(fake.subscriptions.at(-1).groups).toEqual({ workflow_events: [11], jobs: ["status_changed"] });
    f.release();
  });

  test("AWX not reachable at all : polled from the start, no live socket", async () => {
    fake.down = true;
    const f = followWorkflow(credsRunner, api(), 11);
    await until(() => fake.upgrades.length >= 2, 3000);
    expect(f.live()).toBe(false);
    f.release();
    expect(openChannels()).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// The tracker
// ---------------------------------------------------------------------------------------------

const launched = () => ({ id: 1, type: "workflow_job", url: "/api/v2/workflow_jobs/1/", related: { workflow_nodes: "/api/v2/workflow_jobs/1/workflow_nodes/" } });

describe("the workflow tracker with the AWX websocket", () => {
  test("an event wakes the tracker : it reads now, not after its wait", async () => {
    const run = Awx.trackWorkflowJob(credsRunner, launched(), 7, 0);
    // followed : after the confirmation's catch-up read, it waits for an event
    await until(() => wss.clients.size === 1 && fake.subscriptions.length >= 1, 8000);
    await new Promise((r) => setTimeout(r, 1500));
    const polls = fake.polls;
    fake.nodeStatus = "successful";
    fake.finished = true;
    const pushed = Date.now();
    push(1);
    expect(await run).toBe(true);
    // read at once, not at the end of the safety wait
    expect(Date.now() - pushed).toBeLessThan(1500);
    expect(fake.polls).toBe(polls + 1);
    expect(ended.status).toBe("success");
    expect(outputs.join("\n")).toMatch(/WORKFLOW NODE \[node\] \(successful\)/);
    // done : the socket no longer follows it, and closed
    expect(openChannels()).toBe(0);
  }, 15000);

  test("followed, the tracker is not polled : it reads on events only, the end pushed too", async () => {
    const run = Awx.trackWorkflowJob(credsRunner, launched(), 7, 0);
    await until(() => wss.clients.size === 1 && fake.subscriptions.length >= 1, 8000);
    // the confirmation's catch-up read, then quiet
    await new Promise((r) => setTimeout(r, 1500));
    const polls = fake.polls;
    await new Promise((r) => setTimeout(r, 3000));
    expect(fake.polls).toBe(polls);
    // a node changes : one read for the events pushed together
    push(1, "running");
    push(1, "running");
    await until(() => fake.polls === polls + 1, 2000);
    await new Promise((r) => setTimeout(r, 300));
    expect(fake.polls).toBe(polls + 1);
    // the workflow's own end, pushed on jobs status_changed : read at once, done
    fake.nodeStatus = "successful";
    fake.finished = true;
    const pushed = Date.now();
    pushStatus(1);
    expect(await run).toBe(true);
    expect(Date.now() - pushed).toBeLessThan(1500);
    expect(ended.status).toBe("success");
  }, 20000);

  test("a refused subscription : the tracker polls as without the setting", async () => {
    appConfig.awxWorkflowPollMaxSeconds = 1;
    fake.xrfMismatch = true;
    const run = Awx.trackWorkflowJob(tokenRunner, launched(), 7, 0);
    await until(() => fake.subscriptions.length >= 1 && fake.polls >= 2, 5000);
    fake.nodeStatus = "successful";
    fake.finished = true;
    const at = Date.now();
    expect(await run).toBe(true);
    // a second at most, as polling every second does
    expect(Date.now() - at).toBeLessThan(2500);
    expect(openChannels()).toBe(0);
  }, 15000);

  test("off : the tracker polls, no socket opened", async () => {
    appConfig.awxWebsocket = false;
    appConfig.awxWorkflowPollMaxSeconds = 1;
    const run = Awx.trackWorkflowJob(credsRunner, launched(), 7, 0);
    await until(() => fake.polls >= 2, 5000);
    fake.nodeStatus = "successful";
    fake.finished = true;
    expect(await run).toBe(true);
    expect(fake.upgrades).toHaveLength(0);
    expect(fake.logins).toBe(0);
  }, 15000);

  test("taken over by another node : the tracker stops and the socket lets the workflow go", async () => {
    const run = Awx.trackWorkflowJob(credsRunner, launched(), 7, 0);
    await until(() => fake.subscriptions.length >= 1 && fake.polls >= 1, 5000);
    fake.takenOver = true;
    // the event wakes it : it finds out at once
    push(1);
    expect(await run).toBe("Followed by another node");
    expect(openChannels()).toBe(0);
    expect(ended).toBeNull();
  }, 15000);
});

describe("a single job with the AWX websocket", () => {
  test("followed on job_events beside the workflows : a line of its output wakes it", async () => {
    const w = followWorkflow(credsRunner, api(), 11);
    const j = followJob(credsRunner, api(), 2);
    await until(() => w.live() && j.live());
    expect(openChannels()).toBe(1);
    expect(fake.subscriptions.at(-1).groups).toEqual({ workflow_events: [11], jobs: ["status_changed"], job_events: [2] });
    await j.wait(10);
    const waitJ = j.wait(5000);
    pushLine(2, 1);
    expect(await waitJ).toBe(true);
    j.release();
    await until(() => !fake.subscriptions.at(-1).groups.job_events);
    expect(fake.subscriptions.at(-1).groups).toEqual({ workflow_events: [11], jobs: ["status_changed"] });
    w.release();
  });

  test("the tracker is not polled : it reads when a line or its end is pushed", async () => {
    const run = Awx.trackJob(credsRunner, { id: 2, type: "job", url: "/api/v2/jobs/2/", related: { stdout: "/api/v2/jobs/2/stdout/", job_events: "/api/v2/jobs/2/job_events/" } }, 7, 0);
    await until(() => wss.clients.size === 1 && fake.subscriptions.length >= 1, 8000);
    // the confirmation's catch-up read, then quiet : no read without an event
    await new Promise((r) => setTimeout(r, 1500));
    const reads = fake.jobReads;
    await new Promise((r) => setTimeout(r, 3000));
    expect(fake.jobReads).toBe(reads);
    // lines of its output pushed together : one read, its output printed
    fake.jobOutput += "\nTASK [y]";
    pushLine(2, 2);
    pushLine(2, 3);
    await until(() => fake.jobReads === reads + 1, 2000);
    await new Promise((r) => setTimeout(r, 300));
    expect(fake.jobReads).toBe(reads + 1);
    expect(outputs.join("\n")).toMatch(/TASK \[y\]/);
    // its end, pushed on jobs status_changed : read at once, then its final read, done
    fake.jobFinished = true;
    const pushed = Date.now();
    pushStatus(2);
    expect(await run).toBe(true);
    expect(Date.now() - pushed).toBeLessThan(3000);
    expect(ended.status).toBe("success");
    expect(openChannels()).toBe(0);
  }, 20000);

  test("off : a single job is polled every second, no socket", async () => {
    appConfig.awxWebsocket = false;
    const run = Awx.trackJob(credsRunner, { id: 2, type: "job", url: "/api/v2/jobs/2/", related: { stdout: "/api/v2/jobs/2/stdout/", job_events: "/api/v2/jobs/2/job_events/" } }, 7, 0);
    await new Promise((r) => setTimeout(r, 2500));
    expect(fake.jobReads).toBeGreaterThanOrEqual(2);
    fake.jobFinished = true;
    expect(await run).toBe(true);
    expect(fake.upgrades).toHaveLength(0);
  }, 15000);
});
