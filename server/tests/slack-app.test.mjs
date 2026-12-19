// A Slack channel delivered by a Slack app (delivery app) : how it is checked
// (models/notificationChannel.model.js), what its bot posts with chat.postMessage, its Approve and
// Reject buttons (lib/notifiers.js), and its message edited on every vote and when the stage ends
// (models/approvalMessage.model.js). An incoming webhook stays as it was.
import { describe, test, expect, vi, beforeEach } from "vitest";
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

// the channels and credentials by name
let channels = [];
let credentials = {};
vi.mock("../src/models/crud.model.js", () => ({
  default: class {
    static changed() {}
    static isSecretMask(v) {
      return typeof v === "string" && /^\*{8,}$/.test(v);
    }
    static async findByName(modelName, name) {
      if (modelName === "notificationchannel") return channels.find((c) => c.name === name) || null;
      return credentials[name] ? { ...credentials[name] } : null;
    }
    static async findById(modelName, id) {
      return channels.find((c) => String(c.id) === String(id)) || null;
    }
    static async findAll() {
      return channels;
    }
    static async create() {
      return 7;
    }
    static async update(modelName, data) {
      return data;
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

// what axios was asked ; Slack's Web API answers by method (slackAnswers), a webhook "ok"
const requests = [];
let slackAnswers = {};
vi.mock("axios", () => ({
  default: async (config) => {
    requests.push(config);
    const method = String(config.url).split("/").pop();
    if (/\/api\/[a-z.]+$/i.test(config.url)) return { status: 200, data: slackAnswers[method] || { ok: true } };
    return { status: 200, data: "ok" };
  },
}));

const notifiers = await import("../src/lib/notifiers.js");
const NotificationChannel = (await import("../src/models/notificationChannel.model.js")).default;
const { isSlackApp, SLACK_DELIVERIES } = await import("../src/models/notificationChannel.model.js");
const { default: ApprovalMessage, isEditable } = await import("../src/models/approvalMessage.model.js");

const URL = "https://af.example.com";
const ROUND = "0b0c-round";
const app = { id: 9, name: "ops-app", type: "slack", delivery: "app", enabled: 1, chat_id: "C0123", token_credential: "slack-bot", app_token_credential: "slack-app" };
const hook = { id: 8, name: "ops-hook", type: "slack", delivery: "webhook", enabled: 1, webhook_url: "https://hooks.slack.com/x" };

let job;
let votes;
let messages;

beforeEach(() => {
  queries.length = 0;
  requests.length = 0;
  channels = [app, hook];
  credentials = { "slack-bot": { name: "slack-bot", credential_type: "api" }, "slack-app": { name: "slack-app", credential_type: "api" }, smtp: { name: "smtp", credential_type: "smtp" } };
  resolved = { "^slack-bot$": { user: "", password: "xoxb-1" }, "^slack-app$": { user: "", password: "xapp-1" } };
  slackAnswers = { "chat.postMessage": { ok: true, channel: "C0123", ts: "1700000000.000100" } };
  job = { id: 42, status: "approve", abort_requested: 0, approval: { title: "Deploy", roles: ["ops"], required: 2, round: ROUND } };
  votes = [];
  messages = [
    { id: 1, job_id: 42, round: ROUND, channel: "ops-app", channel_type: "slack", chat_id: "C0123", message_id: "1700000000.000100", title: "Deploy", text: "Please approve", ended: 0 },
    { id: 2, job_id: 42, round: ROUND, channel: "ops-hook", channel_type: "slack", chat_id: null, message_id: null, title: "Deploy", text: "Please approve", ended: 0 },
  ];
  rules = [
    { match: /SELECT url FROM AnsibleForms\.`settings`/, rows: [{ url: URL + "/" }] },
    { match: /SELECT default_timezone/, rows: [{ default_timezone: "Europe/Brussels" }] },
    { match: /FROM AnsibleForms\.`approval_messages` WHERE job_id = \? AND ended = 0/, rows: () => messages.filter((m) => !m.ended) },
    {
      match: /^UPDATE AnsibleForms\.`approval_messages` SET ended = 1/,
      rows: (sql, args) => {
        const row = messages.find((m) => m.id === args[0] && !m.ended);
        if (row) row.ended = 1;
        return { affectedRows: row ? 1 : 0 };
      },
    },
    { match: /FROM AnsibleForms\.`jobs` WHERE id = \?/, rows: () => (job ? [{ ...job, approval: JSON.stringify(job.approval) }] : []) },
    { match: /FROM AnsibleForms\.`approval_votes` WHERE job_id = \?/, rows: () => votes },
  ];
});

const at = (hhmm) => new Date(`2026-12-21T${hhmm}:00Z`);
const approval = { title: "Deploy", text: "Please approve", link: `${URL}/jobs/42`, approval: { jobId: 42, round: ROUND } };
const buttonsIn = (body) => body.blocks.find((b) => b.type === "actions")?.elements || [];

describe("a channel checked by its delivery", () => {
  test("webhook or app ; a Slack channel without one is a webhook, another value refused", async () => {
    expect(SLACK_DELIVERIES).toEqual(["webhook", "app"]);
    const data = { name: "s", type: "slack", webhook_url: "https://hooks.slack.com/x" };
    await NotificationChannel.create(data);
    expect(data.delivery).toBe("webhook");
    await expect(NotificationChannel.create({ name: "s", type: "slack", delivery: "bot", webhook_url: "https://hooks.slack.com/x" })).rejects.toThrow(/posts through webhook or app: 'bot' is not one/);
    const upper = { name: "s", type: "slack", delivery: "APP", chat_id: "C1", token_credential: "slack-bot", app_token_credential: "slack-app" };
    await NotificationChannel.create(upper);
    expect(upper.delivery).toBe("app");
  });

  test("a Slack app needs its channel's ID and both tokens, api credentials ; no webhook address", async () => {
    const base = { name: "s", type: "slack", delivery: "app", chat_id: "C1", token_credential: "slack-bot", app_token_credential: "slack-app" };
    await expect(NotificationChannel.create({ ...base })).resolves.toBe(7);
    await expect(NotificationChannel.create({ ...base, chat_id: "" })).rejects.toThrow(/needs the ID of the Slack channel/);
    await expect(NotificationChannel.create({ ...base, token_credential: "" })).rejects.toThrow(/credential of its bot token/);
    await expect(NotificationChannel.create({ ...base, app_token_credential: "" })).rejects.toThrow(/credential of its app-level token/);
    await expect(NotificationChannel.create({ ...base, app_token_credential: "smtp" })).rejects.toThrow(/needs an api credential: 'smtp' is not one/);
    await expect(NotificationChannel.create({ ...base, token_credential: "nope" })).rejects.toThrow(/No credential named 'nope'/);
  });

  test("turned into a Slack app : its stored fields count, and a webhook again needs its address", async () => {
    channels = [{ ...hook, webhook_url: null }];
    await expect(NotificationChannel.update({ delivery: "app" }, 8)).rejects.toThrow(/needs the ID of the Slack channel/);
    await expect(NotificationChannel.update({ delivery: "app", chat_id: "C1", token_credential: "slack-bot", app_token_credential: "slack-app" }, 8)).resolves.toBeTruthy();
    channels = [{ ...app }];
    await expect(NotificationChannel.update({ delivery: "webhook" }, 9)).rejects.toThrow(/needs its webhook address/);
  });

  test("isSlackApp : a Slack channel with delivery app only", () => {
    expect(isSlackApp(app)).toBe(true);
    expect(isSlackApp({ ...app, delivery: "APP" })).toBe(true);
    expect(isSlackApp(hook)).toBe(false);
    expect(isSlackApp({ type: "slack" })).toBe(false);
    expect(isSlackApp({ ...app, type: "teams" })).toBe(false);
    expect(isSlackApp(null)).toBe(false);
  });
});

describe("the buttons' value", () => {
  test("the job, the round and the choice, read back ; anything else is none", () => {
    const value = notifiers.slackValue(42, ROUND, "approve");
    expect(notifiers.readSlackValue(value)).toEqual({ job: 42, round: ROUND, decision: "approve" });
    expect(notifiers.readSlackValue("not json")).toBeNull();
    expect(notifiers.readSlackValue(JSON.stringify({ job: 42, round: ROUND, decision: "maybe" }))).toBeNull();
    expect(notifiers.readSlackValue(JSON.stringify({ job: "x", round: ROUND, decision: "reject" }))).toBeNull();
    expect(notifiers.readSlackValue(JSON.stringify({ job: 42, round: "", decision: "reject" }))).toBeNull();
    expect(notifiers.readSlackValue(undefined)).toBeNull();
  });
});

describe("what the bot posts", () => {
  test("an approval : the text, then Approve, Reject, each asking first, and Open the job", () => {
    const body = notifiers.slackAppBody(approval, "Open the job");
    expect(body.text).toBe("Deploy\nPlease approve");
    expect(body.blocks[0]).toEqual({ type: "section", text: { type: "mrkdwn", text: "*Deploy*\nPlease approve" } });
    const [approve, reject, open] = buttonsIn(body);
    expect(approve).toMatchObject({ action_id: "af_approve", style: "primary", text: { text: "Approve" } });
    expect(JSON.parse(approve.value)).toEqual({ job: 42, round: ROUND, decision: "approve" });
    expect(approve.confirm.title.text).toBe("Approve job 42?");
    expect(approve.confirm.confirm.text).toBe("Approve");
    expect(approve.confirm.deny.text).toBe("Cancel");
    expect(reject).toMatchObject({ action_id: "af_reject", style: "danger", confirm: { style: "danger", title: { text: "Reject job 42?" } } });
    expect(open).toEqual({ type: "button", action_id: "af_open", text: { type: "plain_text", text: "Open the job" }, url: `${URL}/jobs/42` });
  });

  test("another notification : Open only ; no link, no buttons ; the votes as a context line", () => {
    expect(buttonsIn(notifiers.slackAppBody({ title: "t", text: "x", link: `${URL}/jobs/1` })).map((b) => b.action_id)).toEqual(["af_open"]);
    const bare = notifiers.slackAppBody({ title: "t", text: "x" });
    expect(bare.blocks.map((b) => b.type)).toEqual(["section"]);
    const lines = notifiers.slackAppBody(approval, "Open", ["Approved by maria at 10:42.", "1 of 2 approvals."]);
    expect(lines.blocks[1]).toEqual({ type: "context", elements: [{ type: "mrkdwn", text: "Approved by maria at 10:42.\n1 of 2 approvals." }] });
  });

  test("the text escaped as Slack's mrkdwn, and cut to fit a section", () => {
    const body = notifiers.slackAppBody({ title: "<b>&", text: "y".repeat(4000) });
    expect(body.blocks[0].text.text.startsWith("*&lt;b&gt;&amp;*\n")).toBe(true);
    expect(body.blocks[0].text.text.length).toBeLessThanOrEqual(2900);
  });

  test("send : chat.postMessage with the bot token in its channel, and where the message is", async () => {
    const sink = {};
    await notifiers.send(app, approval, [], sink);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://slack.com/api/chat.postMessage");
    expect(requests[0].headers.Authorization).toBe("Bearer xoxb-1");
    expect(requests[0].data.channel).toBe("C0123");
    expect(buttonsIn(requests[0].data).map((b) => b.action_id)).toEqual(["af_approve", "af_reject", "af_open"]);
    expect(sink.ref).toEqual({ chat_id: "C0123", message_id: "1700000000.000100" });
  });

  test("an incoming webhook stays as it was : its address, URL buttons, nothing kept", async () => {
    const sink = {};
    await notifiers.send(hook, approval, [], sink);
    expect(requests[0].url).toBe(hook.webhook_url);
    expect(JSON.stringify(requests[0].data)).not.toContain("af_approve");
    expect(sink.ref ?? null).toBeNull();
  });

  test("Slack's refusal is a failure, its error kept ; the api_url its own Web API", async () => {
    slackAnswers["chat.postMessage"] = { ok: false, error: "not_in_channel" };
    const err = await notifiers.send(app, approval).catch((e) => e);
    expect(err.slackError).toBe("not_in_channel");
    expect(err.message).not.toContain("xoxb-1");
    await notifiers.slackApi({ ...app, api_url: "https://slack.example.com/api/" }, "auth.test").catch(() => null);
    expect(requests.at(-1).url).toBe("https://slack.example.com/api/auth.test");
  });

  test("a token whose credential is gone : said, without calling Slack", async () => {
    resolved = {};
    await expect(notifiers.slackApi(app, "auth.test")).rejects.toThrow(/bot token credential 'slack-bot' is not found/);
    await expect(notifiers.slackApi(app, "apps.connections.open", {}, { token: "app" })).rejects.toThrow(/app-level token credential 'slack-app'/);
    expect(requests).toHaveLength(0);
  });

  test("the approval's notification carries its job and round", () => {
    expect(read("src/models/job.model.js")).toMatch(/approval: round \? \{ jobId: jobid, round \} : null/);
  });
});

describe("its message edited", () => {
  test("editable : a Slack message with its place, as Telegram's ; a webhook's is not", () => {
    expect(isEditable(messages[0])).toBe(true);
    expect(isEditable(messages[1])).toBe(false);
    expect(isEditable({ channel_type: "teams", message_id: "x" })).toBe(false);
  });

  test("a vote while the stage runs : chat.update, the votes under the text, its buttons kept", async () => {
    votes = [{ user: "maria", user_type: "ldap", vote: "approve", round: ROUND, on_behalf_of: null, created_at: at("09:42") }];
    await ApprovalMessage.changed(42);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://slack.com/api/chat.update");
    expect(requests[0].data).toMatchObject({ channel: "C0123", ts: "1700000000.000100" });
    expect(JSON.stringify(requests[0].data.blocks)).toContain("Approved by maria at 10:42.");
    expect(buttonsIn(requests[0].data).map((b) => b.action_id)).toEqual(["af_approve", "af_reject", "af_open"]);
  });

  test("the stage ends : edited without Approve and Reject ; the webhook's one follow-up", async () => {
    job = { ...job, status: "success" };
    votes = [
      { user: "maria", user_type: "ldap", vote: "approve", round: ROUND, on_behalf_of: null, created_at: at("09:42") },
      { user: "john", user_type: "ldap", vote: "approve", round: ROUND, on_behalf_of: null, created_at: at("09:50") },
    ];
    await ApprovalMessage.changed(42);
    const update = requests.find((r) => /chat\.update$/.test(r.url));
    expect(buttonsIn(update.data).map((b) => b.action_id)).toEqual(["af_open"]);
    expect(requests.filter((r) => /chat\.postMessage$/.test(r.url))).toHaveLength(0);
    expect(requests.filter((r) => r.url === hook.webhook_url)).toHaveLength(1);
    expect(messages.every((m) => m.ended === 1)).toBe(true);
  });

  test("a channel turned back into a webhook : nothing edited, never throws", async () => {
    channels = [{ ...app, delivery: "webhook" }, hook];
    votes = [{ user: "maria", user_type: "ldap", vote: "approve", round: ROUND, on_behalf_of: null, created_at: at("09:42") }];
    await expect(ApprovalMessage.changed(42)).resolves.toBeUndefined();
    expect(requests.filter((r) => /chat\.update$/.test(r.url))).toHaveLength(0);
  });

  test("Slack refuses the edit : only logged", async () => {
    slackAnswers["chat.update"] = { ok: false, error: "message_not_found" };
    votes = [{ user: "maria", user_type: "ldap", vote: "approve", round: ROUND, on_behalf_of: null, created_at: at("09:42") }];
    await expect(ApprovalMessage.changed(42)).resolves.toBeUndefined();
  });
});

describe("where it is wired", () => {
  test("the columns : both SQL files, the patch, the manifest, the crud fields, the seed", () => {
    for (const file of ["src/db/create_schema_and_tables.sql", "src/db/create_notification_channels_table.sql"]) {
      const sql = read(file);
      expect(sql).toMatch(/`delivery` varchar\(20\) DEFAULT 'webhook'/);
      expect(sql).toMatch(/`app_token_credential` varchar\(250\) DEFAULT NULL/);
    }
    const schema = read("src/models/schema.model.js");
    expect(schema).toMatch(/addColumn\("notification_channels", "delivery", "varchar\(20\)", true, "'webhook'"\)/);
    expect(schema).toMatch(/addColumn\("notification_channels", "app_token_credential", "varchar\(250\)", true, "NULL"\)/);
    expect(schema).toContain("'notification_channels.delivery', 'notification_channels.app_token_credential'");
    expect(read("config/crud.config.js")).toMatch(/\{ name: 'app_token_credential' \}/);
    expect(read("src/lib/seed-schema.js")).toMatch(/delivery: \{ type: "string", enum: \["webhook", ?"app"\] \}/);
  });

  test("its app-level token is a credential's use and a repository reference", () => {
    expect(read("src/models/credential.model.v2.js")).toMatch(/table: 'notification_channels', column: 'app_token_credential'/);
    expect(read("src/lib/repoObjects/notifications.js")).toMatch(/field: "app_token_credential", type: "credentials"/);
    expect(read("src/controllers/v2/notificationChannel.controller.js")).toMatch(/"credential", ?"token_credential", ?"app_token_credential"/);
  });
});
