// A Slack app's Socket Mode connections (lib/slackSocket.js) : opened on the worker only, one per
// app-level token, acknowledged and deduplicated envelopes, and a click on Approve or Reject
// checked, mapped to its user by email and voted as in the app ; the channel's Test with clear
// hints (controllers/v2/notificationChannel.controller.js).
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "events";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

process.env.DB_HOST ||= "localhost";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, "..", file), "utf8");

// the queries ; each answered by the first rule whose pattern matches (else [])
const queries = [];
let rules = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, args) => {
      queries.push({ sql, args });
      const rule = rules.find((r) => r.match.test(sql));
      if (!rule) return [];
      return typeof rule.rows === "function" ? rule.rows(sql, args) : rule.rows;
    },
  },
}));

// the channels by name
let channels = [];
vi.mock("../src/models/crud.model.js", () => ({
  default: class {
    static changed() {}
    static isSecretMask() {
      return false;
    }
    static async findByName(modelName, name) {
      return modelName === "notificationchannel" ? channels.find((c) => c.name === name) || null : null;
    }
    static async findAll() {
      return channels;
    }
  },
}));

// a credential resolved for use, by its exact-name regex
let resolved = {};
vi.mock("../src/models/credential.model.v2.js", () => ({
  default: {
    resolveCredential: async (regex) => resolved[regex] || null,
    resolveByName(name) {
      return this.resolveCredential("^" + String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
    },
  },
}));

// Slack's Web API by method (slackAnswers), the clicks' response_url "ok"
const requests = [];
let slackAnswers = {};
vi.mock("axios", () => ({
  default: async (config) => {
    requests.push(config);
    const method = String(config.url).split("/").pop();
    if (/slack\.com\/api\//.test(config.url)) {
      const answer = typeof slackAnswers[method] === "function" ? slackAnswers[method](config) : slackAnswers[method];
      return { status: 200, data: answer || { ok: true } };
    }
    return { status: 200, data: "ok" };
  },
}));

// the sockets opened : each a fake that records what is sent
const sockets = [];
vi.mock("ws", () => ({
  default: class extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.sent = [];
      this.closed = false;
      sockets.push(this);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.closed = true;
      this.emit("close");
    }
  },
}));

// holding the worker lock or not ; the nodes another one reads its states from
let holdsLock = true;
let nodes = [];
vi.mock("../src/lib/workerLock.js", () => ({ holdsWorkerLock: () => holdsLock }));
vi.mock("../src/lib/nodes.js", () => ({ listNodes: async () => nodes }));

// the app's users as the delegation helpers see them ; the audit kept
let users = {};
vi.mock("../src/models/approvalDelegation.model.js", () => ({
  configRoles: async () => ({}),
  asUser: async (ref) => users[ref] || { type: ref.split("/")[0], username: ref.split("/")[1], known: false, blocked: false },
}));
const audits = [];
vi.mock("../src/models/audit.model.js", () => ({ default: { log: (entry) => audits.push(entry) } }));

// the job model : who may decide, and the votes given
let decisions = {};
let voteFails = null;
const voted = [];
vi.mock("../src/models/job.model.js", () => ({
  default: {
    decisionsFor: async (user) => decisions[`${user.type}/${user.username}`] || { approve: false, reject: false },
    approve: async (user, id, comment, onBehalfOf, opts) => {
      if (voteFails) throw voteFails;
      voted.push({ vote: "approve", user: `${user.type}/${user.username}`, id, comment, onBehalfOf, opts });
    },
    reject: async (user, id, comment, onBehalfOf, opts) => {
      if (voteFails) throw voteFails;
      voted.push({ vote: "reject", user: `${user.type}/${user.username}`, id, comment, onBehalfOf, opts });
    },
  },
}));

const socket = await import("../src/lib/slackSocket.js");
const { slackValue } = await import("../src/lib/notifiers.js");

const ROUND = "0b0c-round";
const app = { id: 9, name: "ops-app", type: "slack", delivery: "app", enabled: 1, chat_id: "C0123", token_credential: "slack-bot", app_token_credential: "slack-app" };
const app2 = { ...app, id: 10, name: "dev-app", chat_id: "C0456" };
const TS = "1700000000.000100";

let job;
let ownVotes;
let localByEmail;
let directoryByEmail;

beforeEach(() => {
  socket._resetForTests();
  queries.length = 0;
  requests.length = 0;
  sockets.length = 0;
  audits.length = 0;
  voted.length = 0;
  holdsLock = true;
  nodes = [];
  channels = [app];
  resolved = { "^slack-bot$": { user: "", password: "xoxb-1" }, "^slack-app$": { user: "", password: "xapp-1" } };
  slackAnswers = {
    "apps.connections.open": { ok: true, url: "wss://wss.slack.example/link" },
    "auth.test": { ok: true, team_id: "T1", user_id: "UBOT" },
    "users.info": { ok: true, user: { profile: { email: "Maria@Example.com" } } },
  };
  job = { id: 42, status: "approve", approval: JSON.stringify({ title: "Deploy", roles: ["ops"], required: 2, round: ROUND }), user: "bob", user_type: "local", form: "Deploy" };
  ownVotes = [];
  localByEmail = [];
  directoryByEmail = [{ type: "ldap", username: "maria" }];
  users = { "ldap/maria": { type: "ldap", username: "maria", known: true, blocked: false } };
  decisions = { "ldap/maria": { approve: true, reject: true } };
  voteFails = null;
  rules = [
    {
      match: /FROM AnsibleForms\.`approval_messages` WHERE channel_type = 'slack'/,
      rows: (sql, args) => (args[0] === "C0123" && args[1] === TS && args[2] === 42 && args[3] === ROUND ? [{ id: 1, job_id: 42, round: ROUND, channel: "ops-app", channel_type: "slack", chat_id: "C0123", message_id: TS }] : []),
    },
    { match: /FROM AnsibleForms\.`jobs` WHERE id = \?/, rows: () => (job ? [job] : []) },
    { match: /FROM AnsibleForms\.`users` WHERE LOWER\(email\)/, rows: () => localByEmail },
    { match: /FROM AnsibleForms\.`directory_users` WHERE LOWER\(email\)/, rows: () => directoryByEmail },
    { match: /SELECT vote FROM AnsibleForms\.`approval_votes`/, rows: (sql, args) => ownVotes.filter((v) => v.user === `${args[3]}/${args[2]}`).map((v) => ({ vote: v.vote })) },
  ];
});

afterEach(() => socket._resetForTests());

// a click's payload as Slack sends it, and the click read from it
const payload = (over = {}, action = {}) => ({
  type: "block_actions",
  user: { id: "U1", team_id: "T1" },
  team: { id: "T1" },
  channel: { id: "C0123" },
  message: { ts: TS },
  response_url: "https://hooks.slack.com/actions/T1/1/x",
  actions: [{ action_id: "af_approve", value: slackValue(42, ROUND, "approve"), ...action }],
  ...over,
});
const click = (over, action) => socket.clickOf(payload(over, action));
const replies = () => requests.filter((r) => /hooks\.slack\.com\/actions/.test(r.url)).map((r) => r.data);
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("the pure parts", () => {
  test("a token's key : stable, short, never the token", () => {
    expect(socket.tokenKey("xapp-1")).toBe(socket.tokenKey("xapp-1"));
    expect(socket.tokenKey("xapp-1")).not.toBe(socket.tokenKey("xapp-2"));
    expect(socket.tokenKey("xapp-1")).toMatch(/^app-\d+$/);
    expect(socket.tokenKey("xapp-1")).not.toContain("xapp");
  });

  test("a click's answer goes only to Slack, or to a channel's own Web API host", () => {
    expect(socket.safeResponseUrl("https://hooks.slack.com/actions/T1/1/x", new Set())).toBe("https://hooks.slack.com/actions/T1/1/x");
    expect(socket.safeResponseUrl("https://hooks.slack-gov.com/actions/T1/1/x", new Set())).toBe("https://hooks.slack-gov.com/actions/T1/1/x");
    expect(socket.safeResponseUrl("http://hooks.slack.com/actions/x", new Set())).toBeNull();
    expect(socket.safeResponseUrl("https://evil.example.com/slack.com", new Set())).toBeNull();
    expect(socket.safeResponseUrl("https://slack.com.evil.example/x", new Set())).toBeNull();
    expect(socket.safeResponseUrl("http://169.254.169.254/latest", new Set())).toBeNull();
    expect(socket.safeResponseUrl("not a url", new Set())).toBeNull();
    expect(socket.safeResponseUrl("http://127.0.0.1:9788/respond/1", new Set(["127.0.0.1:9788"]))).toBe("http://127.0.0.1:9788/respond/1");
  });

  test("the waits grow, then stay at a minute", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 50].map(socket.backoffMs)).toEqual([1000, 2000, 5000, 10000, 30000, 60000, 60000, 60000]);
    expect(socket.backoffMs(-1)).toBe(1000);
  });

  test("an envelope is handled once", () => {
    expect(socket.seenBefore("e1")).toBe(false);
    expect(socket.seenBefore("e1")).toBe(true);
    expect(socket.seenBefore("")).toBe(false);
  });

  test("a click : our Approve or Reject only, its value naming the same choice", () => {
    expect(click()).toEqual({ decision: "approve", job: 42, round: ROUND, channel: "C0123", ts: TS, user: "U1", team: "T1", enterprise: "", responseUrl: "https://hooks.slack.com/actions/T1/1/x" });
    expect(click({}, { action_id: "af_reject", value: slackValue(42, ROUND, "reject") }).decision).toBe("reject");
    expect(click({}, { action_id: "af_reject" })).toBeNull();
    expect(click({}, { action_id: "af_open", url: "https://af" })).toBeNull();
    expect(click({}, { action_id: "other_app" })).toBeNull();
    expect(click({}, { value: "x" })).toBeNull();
    expect(click({ type: "view_submission" })).toBeNull();
    expect(click({ actions: [] })).toBeNull();
  });

  test("the same workspace : its team, or its Enterprise Grid", () => {
    expect(socket.sameWorkspace({ team: "T1" }, { team: "T1" })).toBe(true);
    expect(socket.sameWorkspace({ team: "T2" }, { team: "T1" })).toBe(false);
    expect(socket.sameWorkspace({ team: "T2", enterprise: "E1" }, { team: "T1", enterprise: "E1" })).toBe(true);
    expect(socket.sameWorkspace({ team: "T1" }, null)).toBe(false);
  });
});

describe("the connections", () => {
  test("opened on the worker, one per app-level token ; hello says connected", async () => {
    channels = [app, app2, { ...app, id: 11, name: "off", enabled: 0 }, { id: 12, name: "hook", type: "slack", delivery: "webhook", enabled: 1 }];
    await socket.reconcileSlackSockets();
    await flush();
    const opens = requests.filter((r) => /apps\.connections\.open$/.test(r.url));
    expect(opens).toHaveLength(1);
    expect(opens[0].headers.Authorization).toBe("Bearer xapp-1");
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe("wss://wss.slack.example/link");
    expect(socket.slackStates()).toMatchObject({ "ops-app": { state: "connecting" }, "dev-app": { state: "connecting" } });
    sockets[0].emit("message", JSON.stringify({ type: "hello" }));
    await flush();
    expect(socket.slackStates()["ops-app"].state).toBe("connected");
    expect(socket.slackStates().off).toBeUndefined();
    // again : nothing new
    await socket.reconcileSlackSockets();
    await flush();
    expect(sockets).toHaveLength(1);
  });

  test("not the worker : none, and those open closed", async () => {
    await socket.reconcileSlackSockets();
    await flush();
    expect(sockets).toHaveLength(1);
    holdsLock = false;
    await socket.reconcileSlackSockets();
    expect(sockets[0].closed).toBe(true);
    expect(socket.slackStates()).toEqual({});
  });

  test("its channel gone or turned off : closed ; another token : its own", async () => {
    await socket.reconcileSlackSockets();
    await flush();
    channels = [{ ...app2, app_token_credential: "other-app" }];
    resolved["^other-app$"] = { user: "", password: "xapp-2" };
    await socket.reconcileSlackSockets();
    await flush();
    expect(sockets[0].closed).toBe(true);
    expect(sockets).toHaveLength(2);
    expect(Object.keys(socket.slackStates())).toEqual(["dev-app"]);
  });

  test("a token Slack refuses : an error state with Slack's reason, tried again later", async () => {
    slackAnswers["apps.connections.open"] = { ok: false, error: "invalid_auth" };
    await socket.reconcileSlackSockets();
    await flush();
    expect(sockets).toHaveLength(0);
    expect(socket.slackStates()["ops-app"]).toMatchObject({ state: "error", message: "invalid_auth" });
  });

  test("a credential that is gone : said on the channel, nothing opened", async () => {
    resolved = {};
    await socket.reconcileSlackSockets();
    expect(socket.slackStates()["ops-app"]).toMatchObject({ state: "error" });
    expect(socket.slackStates()["ops-app"].message).toMatch(/app-level token credential 'slack-app' is not found/);
    expect(requests).toHaveLength(0);
  });

  test("disconnect : closed and opened again ; link_disabled says Socket Mode is off", async () => {
    vi.useFakeTimers();
    try {
      await socket.reconcileSlackSockets();
      await vi.advanceTimersByTimeAsync(0);
      sockets[0].emit("message", JSON.stringify({ type: "disconnect", reason: "refresh_requested" }));
      expect(sockets[0].closed).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(sockets).toHaveLength(2);
      sockets[1].emit("message", JSON.stringify({ type: "disconnect", reason: "link_disabled" }));
      expect(socket.slackStates()["ops-app"]).toMatchObject({ state: "error", message: "Socket Mode is turned off in the Slack app" });
    } finally {
      vi.useRealTimers();
    }
  });

  test("every envelope acknowledged, a click handled once", async () => {
    await socket.reconcileSlackSockets();
    await flush();
    const ws = sockets[0];
    const envelope = JSON.stringify({ type: "interactive", envelope_id: "env-1", payload: payload() });
    ws.emit("message", envelope);
    ws.emit("message", envelope);
    ws.emit("message", JSON.stringify({ type: "events_api", envelope_id: "env-2", payload: {} }));
    ws.emit("message", "not json");
    await new Promise((r) => setTimeout(r, 20));
    expect(ws.sent).toEqual([{ envelope_id: "env-1" }, { envelope_id: "env-1" }, { envelope_id: "env-2" }]);
    expect(voted).toHaveLength(1);
  });

  test("the teams asked once : a periodic check keeps them, a changed Web API address asks again", async () => {
    channels = [app];
    await socket.reconcileSlackSockets();
    await socket.handleClick(click());
    voted.length = 0;
    await socket.reconcileSlackSockets();
    await socket.handleClick(click({}, { action_id: "af_reject", value: slackValue(42, ROUND, "reject") }));
    expect(requests.filter((r) => /auth\.test$/.test(r.url))).toHaveLength(1);
    channels = [{ ...app, api_url: "https://slack.example.com/api" }];
    await socket.reconcileSlackSockets();
    await socket.handleClick(click());
    expect(requests.filter((r) => /auth\.test$/.test(r.url))).toHaveLength(2);
  });

  test("another node : the worker's states, from its heartbeat", async () => {
    holdsLock = false;
    nodes = [{ isWorker: false, alive: true, info: {} }, { isWorker: true, alive: true, info: { slack: { "ops-app": { state: "connected" } } } }];
    expect(await socket.connectionStates()).toEqual({ "ops-app": { state: "connected" } });
    nodes = [];
    expect(await socket.connectionStates()).toEqual({});
  });
});

describe("a click", () => {
  test("the clicker's vote, as in the app, in Slack ; audited", async () => {
    expect(await socket.handleClick(click())).toBe("voted");
    expect(voted).toEqual([{ vote: "approve", user: "ldap/maria", id: 42, comment: null, onBehalfOf: null, opts: { via: "Slack" } }]);
    expect(audits).toEqual([{ user: users["ldap/maria"], action: "job.approve", outcome: "success", targetType: "job", target: "42", detail: { via: "slack", channel: "ops-app" } }]);
    // the email asked with the bot token, lower case
    expect(requests.find((r) => /users\.info$/.test(r.url)).data).toEqual({ user: "U1" });
    expect(queries.find((q) => /directory_users/.test(q.sql)).args).toEqual(["maria@example.com"]);
    expect(replies()).toEqual([]);
  });

  test("Reject : the reject vote", async () => {
    expect(await socket.handleClick(click({}, { action_id: "af_reject", value: slackValue(42, ROUND, "reject") }))).toBe("voted");
    expect(voted[0]).toMatchObject({ vote: "reject", opts: { via: "Slack" } });
    expect(audits[0].action).toBe("job.reject");
  });

  const refused = async (key, text) => {
    expect(await socket.handleClick(click())).toBe(key);
    expect(voted).toHaveLength(0);
    const said = replies();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ response_type: "ephemeral", replace_original: false });
    expect(said[0].text).toBe(text);
  };

  test("a message we did not post, or of another connection : unknown", async () => {
    rules[0].rows = [];
    await refused("slackUnknownMessage", "AnsibleForms does not know this message: decide in the app.");
  });

  test("its channel turned off or no longer a Slack app : unknown", async () => {
    channels = [{ ...app, enabled: 0 }];
    await refused("slackUnknownMessage", "AnsibleForms does not know this message: decide in the app.");
  });

  test("another workspace", async () => {
    slackAnswers["auth.test"] = { ok: true, team_id: "T9" };
    await refused("slackOtherWorkspace", "This message belongs to another Slack workspace.");
  });

  test("decided already, or another round", async () => {
    job = { ...job, status: "success" };
    await refused("slackDecided", "Job 42's approval is already decided.");
  });

  test("the click that ended the stage, repeated : silent, not decided", async () => {
    job = { ...job, status: "success" };
    ownVotes = [{ user: "ldap/maria", vote: "approve" }];
    expect(await socket.handleClick(click())).toBe("repeated");
    expect(replies()).toEqual([]);
    expect(voted).toHaveLength(0);
  });

  test("an old round's button", async () => {
    job = { ...job, approval: JSON.stringify({ title: "Deploy", roles: ["ops"], round: "new-round" }) };
    await refused("slackDecided", "Job 42's approval is already decided.");
  });

  test("no user with that email", async () => {
    directoryByEmail = [];
    await refused("slackUnknownUser", "No AnsibleForms user who signed in has your Slack email address.");
  });

  test("a blocked user", async () => {
    users["ldap/maria"].blocked = true;
    await refused("slackBlocked", "Your AnsibleForms user is blocked.");
  });

  test("not an approver of this stage", async () => {
    decisions = {};
    await refused("slackNotApprover", "You are not an approver of this stage of job 42.");
  });

  test("several users with that email : the one who may decide ; two who may : ambiguous", async () => {
    localByEmail = [{ username: "maria" }];
    users["local/maria"] = { type: "local", username: "maria", known: true, blocked: false };
    expect(await socket.handleClick(click())).toBe("voted");
    expect(voted[0].user).toBe("ldap/maria");
    voted.length = 0;
    requests.length = 0;
    decisions["local/maria"] = { approve: true, reject: true };
    await refused("slackAmbiguous", "Several AnsibleForms users have your Slack email address: decide in the app.");
  });

  test("the same vote again : silent ; the other vote after it : already voted", async () => {
    ownVotes = [{ user: "ldap/maria", vote: "approve" }];
    expect(await socket.handleClick(click())).toBe("repeated");
    expect(replies()).toEqual([]);
    expect(voted).toHaveLength(0);
    ownVotes = [{ user: "ldap/maria", vote: "reject" }];
    voteFails = Object.assign(new Error("already voted"), { code: "ALREADY_VOTED" });
    await refused("slackAlreadyVoted", "You already voted on job 42.");
  });

  test("the job model refuses : its reason, audited as denied", async () => {
    voteFails = Object.assign(new Error("You launched this job: another approver must approve it."), { code: "OWN_JOB" });
    await refused("slackRefused", "You launched this job: another approver must approve it.");
    expect(audits[0]).toMatchObject({ action: "job.approve", outcome: "denied", target: "42" });
  });

  test("decided meanwhile, or another failure : said so", async () => {
    voteFails = new Error("Job 42 is not in approval status");
    await refused("slackDecided", "Job 42's approval is already decided.");
    requests.length = 0;
    voteFails = new Error("database gone");
    await refused("slackFailed", "Your vote on job 42 could not be recorded: database gone");
  });

  test("Slack fails to answer who clicked : said, never thrown", async () => {
    slackAnswers["users.info"] = { ok: false, error: "missing_scope" };
    await refused("slackFailed", "Your vote on job 42 could not be recorded: missing_scope");
  });

  test("the email and team asked once, then kept", async () => {
    await socket.handleClick(click());
    await socket.handleClick(click());
    expect(requests.filter((r) => /users\.info$/.test(r.url))).toHaveLength(1);
    expect(requests.filter((r) => /auth\.test$/.test(r.url))).toHaveLength(1);
  });
});

describe("the channel's Test", () => {
  test("each token checked, its failure said with what to do", async () => {
    await expect(socket.checkSlackApp(app, "bot")).resolves.toBeUndefined();
    await expect(socket.checkSlackApp(app, "app")).resolves.toBeUndefined();
    expect(requests.map((r) => [r.url.split("/").pop(), r.headers.Authorization])).toEqual([
      ["auth.test", "Bearer xoxb-1"],
      ["apps.connections.open", "Bearer xapp-1"],
    ]);
    slackAnswers["apps.connections.open"] = { ok: false, error: "not_allowed_token_type" };
    await expect(socket.checkSlackApp(app, "app")).rejects.toThrow("Wrong token: the bot token starts with xoxb-, the app-level token with xapp-. (not_allowed_token_type)");
    slackAnswers["auth.test"] = { ok: false, error: "invalid_auth" };
    await expect(socket.checkSlackApp(app, "bot")).rejects.toThrow(/Slack refused the token/);
  });

  test("the hints : not in the channel, no such channel, a scope missing ; another error as it is", () => {
    const hint = (slackError) => socket.slackHint(Object.assign(new Error("x"), { slackError }), null).message;
    expect(hint("not_in_channel")).toBe("Invite the Slack app's bot to the channel first (/invite). (not_in_channel)");
    expect(hint("channel_not_found")).toMatch(/^No Slack channel has this ID/);
    expect(hint("missing_scope")).toMatch(/chat:write, users:read and users:read.email/);
    expect(hint("not_authed")).toMatch(/^Slack refused the token/);
    expect(hint("ratelimited")).toBe("x");
  });

  test("the controller : the bot first, the test message, then the app-level token ; states on read", () => {
    const controller = read("src/controllers/v2/notificationChannel.controller.js");
    const bot = controller.indexOf('checkSlackApp(channel, "bot", req)');
    const sent = controller.indexOf("await send(channel, message");
    const appToken = controller.indexOf('checkSlackApp(channel, "app", req)');
    expect(bot).toBeGreaterThan(0);
    expect(sent).toBeGreaterThan(bot);
    expect(appToken).toBeGreaterThan(sent);
    expect(controller).toMatch(/connectionStates\(\)/);
  });

  test("started on the worker, stopped on shutdown, reconciled on a change, its states in the heartbeat", () => {
    const init = read("src/init/index.js");
    expect(init).toMatch(/startSlackSockets\(\)/);
    expect(init).toMatch(/onShutdown\(['"]slack['"]/);
    const cluster = read("src/init/cluster.js");
    expect(cluster).toMatch(/onEpoch\("notificationchannel"/);
    expect(cluster).toMatch(/onEpoch\("credential"/);
    expect(cluster).toMatch(/slack: slackStates\(\)/);
  });
});

describe("every language", () => {
  const KEYS = ["confirmApproveTitle", "confirmRejectTitle", "confirmText", "confirmCancel", "slackUnknownMessage", "slackOtherWorkspace", "slackDecided", "slackUnknownUser", "slackBlocked", "slackNotApprover", "slackAmbiguous", "slackAlreadyVoted", "slackRefused", "slackFailed", "slackNotInChannel", "slackChannelNotFound", "slackInvalidAuth", "slackMissingScope", "slackWrongToken"];
  test("each says every reply and hint", async () => {
    for (const lang of ["en", "de", "fr", "it", "es", "nl", "ca", "pt", "ja", "zh", "pl"]) {
      const { default: messages } = await import(`../src/locales/${lang}.js`);
      for (const key of KEYS) expect(messages.notifications?.[key], `${lang} ${key}`).toBeTruthy();
      expect(messages.notifications.confirmApproveTitle).toContain("{id}");
      expect(messages.notifications.slackFailed).toContain("{reason}");
    }
  });
});
