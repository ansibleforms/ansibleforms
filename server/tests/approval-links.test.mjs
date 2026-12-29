// An approval's Approve and Reject links in its notifications (lib/approvalLinks.js, lib/notifiers.js)
// and the messages kept to say what became of it (models/approvalMessage.model.js) : Telegram's
// edited on every vote, Teams' and Slack's followed up once when the stage ends.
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

// what axios was asked ; Telegram's sendMessage answers a message id
const requests = [];
vi.mock("axios", () => ({
  default: async (config) => {
    requests.push(config);
    if (/sendMessage$/.test(config.url)) return { status: 200, data: { ok: true, result: { message_id: 77, chat: { id: -42 } } } };
    return { status: 200, data: "ok" };
  },
}));

const { decideLink, decideLinks } = await import("../src/lib/approvalLinks.js");
const notifiers = await import("../src/lib/notifiers.js");
const { default: ApprovalMessage, outcomeOf, timeOf, statusLines } = await import("../src/models/approvalMessage.model.js");

const URL = "https://af.example.com";
const ROUND = "0b0c-round";
const telegram = { name: "tg", type: "telegram", enabled: 1, token_credential: "tg-bot", chat_id: "-42" };
const teams = { name: "ops-teams", type: "teams", enabled: 1, webhook_url: "https://teams.example.com/hook" };
const slack = { name: "ops-slack", type: "slack", enabled: 1, webhook_url: "https://hooks.slack.com/x" };

// a job waiting on its approval, its votes, and its kept messages
let job;
let votes;
let messages;
function useDatabase() {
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
}

beforeEach(() => {
  queries.length = 0;
  requests.length = 0;
  channels = [telegram, teams, slack];
  resolved = { "^tg-bot$": { user: "", password: "123:ABC" } };
  job = { id: 42, status: "approve", abort_requested: 0, approval: { title: "Deploy", roles: ["ops"], required: 2, round: ROUND } };
  votes = [];
  messages = [
    { id: 1, job_id: 42, round: ROUND, channel: "tg", channel_type: "telegram", chat_id: "-42", message_id: "77", title: "Deploy", text: "Please approve", ended: 0 },
    { id: 2, job_id: 42, round: ROUND, channel: "ops-teams", channel_type: "teams", chat_id: null, message_id: null, title: "Deploy", text: "Please approve", ended: 0 },
    { id: 3, job_id: 42, round: ROUND, channel: "ops-slack", channel_type: "slack", chat_id: null, message_id: null, title: "Deploy", text: "Please approve", ended: 0 },
  ];
  useDatabase();
});

const at = (hhmm) => new Date(`2026-12-21T${hhmm}:00Z`);

describe("the links", () => {
  test("the job's page with the choice and the round ; none without an address or a round", () => {
    expect(decideLink(URL + "/", 42, ROUND, "approve")).toBe(`${URL}/jobs/42?decide=approve&round=${ROUND}`);
    expect(decideLink(URL, 42, ROUND, "reject")).toBe(`${URL}/jobs/42?decide=reject&round=${ROUND}`);
    expect(decideLink("", 42, ROUND, "approve")).toBe("");
    expect(decideLink(URL, 42, "", "approve")).toBe("");
    expect(decideLink(URL, 42, ROUND, "delete")).toBe("");
    expect(decideLinks("", 42, ROUND)).toBeNull();
    expect(decideLinks(URL, 42, ROUND, { approve: "OK", reject: "No" })).toEqual({
      approve: `${URL}/jobs/42?decide=approve&round=${ROUND}`,
      reject: `${URL}/jobs/42?decide=reject&round=${ROUND}`,
      approveLabel: "OK",
      rejectLabel: "No",
    });
  });
});

describe("the bodies", () => {
  const message = {
    title: "Deploy",
    text: "Please approve",
    link: `${URL}/jobs/42`,
    decide: decideLinks(URL, 42, ROUND),
  };

  test("Teams : Approve, Reject and Open, each opening its link", () => {
    const actions = notifiers.teamsBody(message, "Open").attachments[0].content.actions;
    expect(actions.map((a) => [a.type, a.title, a.url])).toEqual([
      ["Action.OpenUrl", "Approve", message.decide.approve],
      ["Action.OpenUrl", "Reject", message.decide.reject],
      ["Action.OpenUrl", "Open", message.link],
    ]);
  });

  test("a Slack webhook : the same as URL buttons, Approve primary and Reject danger", () => {
    const buttons = notifiers.slackBody(message, "Open").blocks[1].elements;
    expect(buttons.map((b) => [b.text.text, b.url, b.style])).toEqual([
      ["Approve", message.decide.approve, "primary"],
      ["Reject", message.decide.reject, "danger"],
      ["Open", message.link, undefined],
    ]);
  });

  test("Telegram : the links in the text, escaped, never URL buttons", () => {
    const body = notifiers.telegramBody(message, "-42", "Open");
    expect(body.reply_markup).toBeUndefined();
    expect(body.text).toContain(`<a href="${message.decide.approve.replace(/&/g, "&amp;")}">Approve</a> · <a href=`);
    expect(body.text.endsWith(`<a href="${message.link}">Open</a>`)).toBe(true);
  });

  test("a webhook : approveLink and rejectLink, empty for any other notification", () => {
    expect(notifiers.payloadValues(message)).toMatchObject({ approveLink: message.decide.approve, rejectLink: message.decide.reject });
    expect(notifiers.payloadValues({ ...message, decide: null })).toMatchObject({ approveLink: "", rejectLink: "" });
  });

  test("without links (no address set) : only what there was, nothing for an approval", () => {
    expect(notifiers.teamsBody({ title: "t", text: "x", link: "", decide: null }).attachments[0].content.actions).toEqual([]);
    expect(notifiers.slackBody({ title: "t", text: "x", link: "" }).blocks).toHaveLength(1);
  });

  test("the approval mail : Approve, Reject and Open", () => {
    const mail = read("templates/email/approval.html");
    expect(mail).toMatch(/href="\$\{approveLink\}"[^>]*>\$\{approveLabel\}<\/a>/);
    expect(mail).toMatch(/href="\$\{rejectLink\}"[^>]*>\$\{rejectLabel\}<\/a>/);
    expect(mail).toMatch(/href="\$\{url\}\/jobs\/\$\{jobid\}"[^>]*>\$\{buttonLabel\}<\/a>/);
    const job = read("src/models/job.model.js");
    expect(job).toMatch(/replaceAll\("\$\{approveLink\}", lit\(decideLink\(url, replacements\.jobid, replacements\.round, "approve"\)\)\)/);
  });
});

describe("where a Telegram message is", () => {
  test("send hands back its chat and message id, sendToChannels its type and place", async () => {
    const sink = {};
    await notifiers.send(telegram, { title: "t", text: "x" }, [], sink);
    expect(sink.ref).toEqual({ chat_id: "-42", message_id: "77" });
    const results = await notifiers.sendToChannels(["tg", "ops-teams"], { title: "t", text: "x" });
    expect(results).toEqual([
      { name: "tg", ok: true, type: "telegram", ref: { chat_id: "-42", message_id: "77" } },
      { name: "ops-teams", ok: true, type: "teams", ref: null },
    ]);
  });

  test("editTelegram : the Bot API's editMessageText, HTML", async () => {
    await notifiers.editTelegram(telegram, { chat_id: "-42", message_id: "77" }, "<b>t</b>");
    expect(requests[0].url).toBe("https://api.telegram.org/bot123:ABC/editMessageText");
    expect(requests[0].data).toMatchObject({ chat_id: "-42", message_id: 77, text: "<b>t</b>", parse_mode: "HTML" });
  });
});

describe("keeping the messages", () => {
  test("one row per channel whose message is followed : Telegram with its place, Teams, Slack", async () => {
    const kept = await ApprovalMessage.recordSent(42, ROUND, [
      { name: "tg", ok: true, type: "telegram", ref: { chat_id: "-42", message_id: "77" } },
      { name: "tg-lost", ok: true, type: "telegram", ref: null },
      { name: "ops-teams", ok: true, type: "teams", ref: null },
      { name: "hook", ok: true, type: "webhook", ref: null },
      { name: "down", ok: false, type: "slack", ref: null },
    ], { title: "Deploy", text: "Please approve" });
    expect(kept).toBe(2);
    const inserts = queries.filter((q) => q.sql.startsWith("INSERT INTO AnsibleForms.`approval_messages`"));
    expect(inserts.map((q) => q.args.slice(0, 6))).toEqual([
      [42, ROUND, "tg", "telegram", "-42", "77"],
      [42, ROUND, "ops-teams", "teams", null, null],
    ]);
  });

  test("the approval notification keeps them, by the stage's round", () => {
    const job = read("src/models/job.model.js");
    expect(job).toMatch(/const round = currentOf\(approval\)\?\.round \|\| null;/);
    expect(job).toMatch(/await ApprovalMessage\.recordSent\(jobid, round, sent, \{ title: subject, text \}\)/);
  });
});

describe("saying what became of it", () => {
  test("a vote while the stage runs : Telegram's message edited, its links kept ; no follow-up", async () => {
    votes = [{ user: "maria", user_type: "ldap", vote: "approve", round: ROUND, on_behalf_of: null, created_at: at("09:42") }];
    await ApprovalMessage.changed(42);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toMatch(/editMessageText$/);
    expect(requests[0].data.text).toContain("Approved by maria at 10:42.");
    expect(requests[0].data.text).toContain("1 of 2 approvals.");
    expect(requests[0].data.text).toContain("decide=approve");
    expect(messages.every((m) => !m.ended)).toBe(true);
  });

  test("a stage with no vote yet : nothing edited (Telegram refuses an edit that changes nothing)", async () => {
    votes = [];
    await ApprovalMessage.changed(42);
    expect(requests).toHaveLength(0);
  });

  test("the stage ends : Telegram edited without its links, Teams and Slack one follow-up each, once", async () => {
    job = { ...job, status: "success" };
    votes = [
      { user: "maria", user_type: "ldap", vote: "approve", round: ROUND, on_behalf_of: null, created_at: at("09:42") },
      { user: "john", user_type: "ldap", vote: "approve", round: ROUND, on_behalf_of: "ldap/ann", created_at: at("09:50") },
    ];
    await ApprovalMessage.changed(42);
    const edit = requests.find((r) => /editMessageText$/.test(r.url));
    expect(edit.data.text).toContain("Approved by maria at 10:42.");
    expect(edit.data.text).not.toContain("Job 42: approved by");
    expect(edit.data.text).not.toContain("decide=");
    const followUps = requests.filter((r) => r.url === teams.webhook_url || r.url === slack.webhook_url);
    expect(followUps).toHaveLength(2);
    expect(JSON.stringify(followUps[0].data)).toContain("Job 42: approved by maria, john, for ldap/ann at 10:50.");
    expect(messages.every((m) => m.ended === 1)).toBe(true);
    requests.length = 0;
    await ApprovalMessage.changed(42);
    expect(requests).toHaveLength(0);
  });

  test("another node said it first : the claim fails, nothing is sent twice", async () => {
    job = { ...job, status: "rejected" };
    rules.unshift({ match: /^UPDATE AnsibleForms\.`approval_messages` SET ended = 1/, rows: { affectedRows: 0 } });
    await ApprovalMessage.changed(42);
    expect(requests).toHaveLength(0);
  });

  test("a deleted job : said deleted, without a link to it", async () => {
    await ApprovalMessage.changed(42, { deleted: true });
    expect(queries.some((q) => q.sql.startsWith("SELECT") && /FROM AnsibleForms\.`jobs` WHERE id/.test(q.sql))).toBe(false);
    const edit = requests.find((r) => /editMessageText$/.test(r.url));
    expect(edit.data.text).toContain("Job 42: deleted while it waited for approval.");
    expect(edit.data.text).not.toContain("<a href");
  });

  test("one run at a time per job : the second waits for the first", async () => {
    const order = [];
    const first = ApprovalMessage.changed(42).then(() => order.push("first"));
    const second = ApprovalMessage.changed(42).then(() => order.push("second"));
    await Promise.all([first, second]);
    expect(order).toEqual(["first", "second"]);
  });

  test("never throws : a channel that fails is only logged", async () => {
    channels = [];
    job = { ...job, status: "rejected" };
    await expect(ApprovalMessage.changed(42)).resolves.toBeUndefined();
  });
});

describe("the outcome of a stage", () => {
  const v = (user, vote, hhmm, extra = {}) => ({ user, user_type: "local", vote, round: ROUND, on_behalf_of: null, created_at: at(hhmm), ...extra });

  test("rejected, timed out, approved, aborted, deleted", () => {
    const base = { status: "rejected", approval: { round: ROUND } };
    expect(outcomeOf(ROUND, [v("bob", "reject", "08:00")], base, { zone: "UTC" })).toEqual({ key: "jobRejected", who: "bob", time: "08:00" });
    expect(outcomeOf(ROUND, [], { status: "success", approval: { round: ROUND, timedOut: "approve" } }, { zone: "UTC", now: at("11:00") }).key).toBe("jobTimedOutApproved");
    expect(outcomeOf(ROUND, [], { status: "rejected", approval: { round: ROUND, timedOut: "reject" } }, { zone: "UTC" }).key).toBe("jobTimedOutRejected");
    const staged = { status: "approve", approval: { stages: [{}, {}], current: { round: "next" }, passed: [{ round: ROUND, how: "timeout", at: at("07:00").toISOString() }] } };
    expect(outcomeOf(ROUND, [], staged, { zone: "UTC" })).toEqual({ key: "jobTimedOutApproved", who: "", time: "07:00" });
    expect(outcomeOf(ROUND, [v("ann", "approve", "09:00")], { status: "success", approval: { round: ROUND } }, { zone: "UTC" })).toEqual({ key: "jobApproved", who: "ann", time: "09:00" });
    expect(outcomeOf(ROUND, [], { status: "running", abort_requested: 1, approval: { round: ROUND } }, {}).key).toBe("jobAborted");
    expect(outcomeOf(ROUND, [], null, {}).key).toBe("jobDeleted");
  });

  test("times in the app's time zone ; a delegate's vote says for whom", () => {
    expect(timeOf(at("09:42"), "Europe/Brussels")).toBe("10:42");
    expect(timeOf(at("09:42"), "Not/AZone")).toMatch(/^\d\d:\d\d$/);
    expect(statusLines(42, [v("john", "approve", "09:00", { on_behalf_of: "ldap/maria" })], 1, null, "UTC")).toEqual(["Approved by john, for ldap/maria at 09:00."]);
 
  });

  test("a stage its votes ended : the votes said once, without the follow-up's line again", () => {
    const one = [v("admin", "approve", "01:06")];
    expect(statusLines(746, one, 1, { key: "jobApproved", who: "admin", time: "01:06" }, "UTC")).toEqual(["Approved by admin at 01:06."]);
    expect(statusLines(746, [v("ann", "reject", "02:00")], 1, { key: "jobRejected", who: "ann", time: "02:00" }, "UTC")).toEqual(["Rejected by ann at 02:00."]);
    // what no vote says keeps its line
    expect(statusLines(746, [], 1, { key: "jobTimedOutRejected", who: "", time: "03:00" }, "UTC")).toHaveLength(1);
  });
});

describe("the hooks", () => {
  const job = read("src/models/job.model.js");
  test("every vote, every timeout, a deleted job ; the messages go with their jobs", () => {
    expect(job.match(/ApprovalMessage\.later\(id\);/g).length).toBeGreaterThanOrEqual(5);
    expect(job.match(/ApprovalMessage\.later\(row\.id\);/g)).toHaveLength(2);
    expect(job).toMatch(/ApprovalMessage\.changed\(id, \{ deleted: true \}\)\s*\.then\(\(\) => ApprovalMessage\.removeFor\(\[id\]\)\)/);
    expect(job).toMatch(/await ApprovalMessage\.removeFor\(ids\)/);
    expect(read("src/models/workflowRun.js")).toMatch(/if \(wasWaiting\) ApprovalMessage\.later\(jobid\);/);
  });

  test("the table : both SQL files, the patch, the manifest", () => {
    for (const file of ["src/db/create_schema_and_tables.sql", "src/db/create_approval_messages_table.sql"]) {
      expect(read(file), file).toMatch(/CREATE TABLE `approval_messages`/);
      expect(read(file), file).toMatch(/KEY `idx_approval_messages_job` \(`job_id`\)/);
    }
    const schema = read("src/models/schema.model.js");
    expect(schema).toMatch(/addTable\("approval_messages"/);
    expect(schema.match(/'approval_delegations', 'approval_messages'\]/g)).toHaveLength(2);
  });

  test("the job's page is told what the user may decide", () => {
    expect(read("src/controllers/v2/job.controller.js")).toMatch(/restData\.decisions = await Job\.decisionsFor\(user, restData\)/);
  });
});
