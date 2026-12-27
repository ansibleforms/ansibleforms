// Observability > Insights : the statistics by hour and by form, the changes by job and host with
// their approvers, and the deliveries kept (lib/insights.js, models/notificationDelivery.model.js).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import appConfig from "./__mocks__/app.config.js";

const queries = [];
let answers = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: vi.fn(async (sql, vars) => {
      queries.push({ sql, vars });
      const hit = answers.find(([part]) => sql.includes(part));
      if (hit?.[1] instanceof Error) throw hit[1];
      return hit ? hit[1] : [];
    }),
  },
}));
const visible = { sql: "1=1", params: [], all: true };
vi.mock("../src/models/job.model.js", () => ({ visibleJobs: vi.fn(async () => visible) }));

const { keptSince, describeStatistics, describeHostChanges, describeHostFailures, describeDeliveries, describeLatestFailures, failedTasks, failureReason, periodStart, MAX_ROWS } = await import("../src/lib/insights.js");
const { default: NotificationDelivery } = await import("../src/models/notificationDelivery.model.js");

beforeEach(() => {
  queries.length = 0;
  answers = [];
  Object.assign(visible, { sql: "1=1", params: [], all: true });
});

describe("the period", () => {
  it("starts where asked, a year ago at most, 30 days ago without one", () => {
    const day = 24 * 60 * 60 * 1000;
    const yesterday = new Date(Date.now() - day).toISOString();
    expect(periodStart(yesterday).toISOString()).toBe(yesterday);
    expect(Math.round((Date.now() - periodStart()) / day)).toBe(30);
    expect(Math.round((Date.now() - periodStart("2001-01-01")) / day)).toBe(366);
  });
});

describe("since when everything is kept", () => {
  const day = 24 * 60 * 60 * 1000;
  const ago = (days) => new Date(Date.now() - days * day).toISOString();
  const kept = appConfig.jobRetentionDays;
  afterEach(() => { appConfig.jobRetentionDays = kept; });

  it("is the first job, or the retention when a job older than it stays", async () => {
    answers = [["MIN(start)", [{ at: ago(50) }]]];
    appConfig.jobRetentionDays = 0;
    expect(Math.round((Date.now() - Date.parse(await keptSince({}))) / day)).toBe(50);
    appConfig.jobRetentionDays = 30;
    expect(Math.round((Date.now() - Date.parse(await keptSince({}))) / day)).toBe(30);
    answers = [["MIN(start)", [{ at: null }]]];
    expect(await keptSince({})).toBeNull();
  });

  it("is the deliveries' own time, and the jobs' too for who does not see them all", async () => {
    appConfig.jobRetentionDays = 0;
    answers = [["MIN(created_at)", [{ at: ago(200) }]], ["MIN(start)", [{ at: ago(10) }]]];
    expect(Math.round((Date.now() - Date.parse(await keptSince({}, true))) / day)).toBe(90);
    Object.assign(visible, { sql: "(j.user=?)", params: ["ann"], all: false });
    expect(Math.round((Date.now() - Date.parse(await keptSince({}, true))) / day)).toBe(10);
  });

  it("a period that ends : each read stops there", async () => {
    const to = ago(1);
    for (const describePage of [describeHostChanges, describeHostFailures, describeDeliveries]) {
      queries.length = 0;
      await describePage({}, ago(3), to);
      expect(queries[0].sql).toMatch(/(j\.start|d\.created_at) < \?/);
      expect(queries[0].vars[1]).toEqual(new Date(to));
      expect(queries[0].vars).toHaveLength((queries[0].sql.match(/\?/g) || []).length);
    }
  });
});

describe("the statistics", () => {
  it("give the outcomes of each hour and the figures of each form", async () => {
    const from = new Date(Date.now() - 86400000).toISOString();
    answers = [
      ["AS hour", [{ hour: 0, form: "Deploy", outcome: "succeeded", runs: 2 }, { hour: 0, form: "Deploy", outcome: "failed", runs: 1 }, { hour: 0, form: "Other", outcome: "failed", runs: 3 }, { hour: 5, form: "Deploy", outcome: "rejected", runs: 1 }]],
      ["AS longest", [{ form: "Deploy", runs: 4, succeeded: "2", failed: "1", aborted: "1", rejected: "0", abandoned: "0", seconds: "90", timed: "2", longest: 60, last: "x" }]],
      ["AS waits", [{ form: "Deploy", waited: "30", waits: 3 }]],
      ["j.user_type, COUNT", [{ form: "Deploy", user: "ann", user_type: "ldap", runs: 3 }, { form: "Deploy", user: "bob", user_type: "local", runs: 1 }]],
    ];
    const out = await describeStatistics({}, from);
    expect(out.hours).toEqual([
      { at: from, form: "Deploy", succeeded: 2, failed: 1, aborted: 0, rejected: 0, abandoned: 0 },
      { at: from, form: "Other", succeeded: 0, failed: 3, aborted: 0, rejected: 0, abandoned: 0 },
      { at: new Date(Date.parse(from) + 5 * 3600000).toISOString(), form: "Deploy", succeeded: 0, failed: 0, aborted: 0, rejected: 1, abandoned: 0 },
    ]);
    expect(out.forms).toEqual([
      { form: "Deploy", runs: 4, succeeded: 2, failed: 1, aborted: 1, rejected: 0, abandoned: 0, seconds: 90, timed: 2, longest: 60, waited: 30, waits: 3, users: 2, topUser: { user: "ann", user_type: "ldap", runs: 3 }, last: "x" },
    ]);
  });

  it("end where asked : a single day", async () => {
    const to = new Date(Date.now() - 3600000).toISOString();
    await describeStatistics({}, undefined, to);
    expect(queries).toHaveLength(4);
    for (const q of queries) {
      expect(q.sql).toContain("AND j.start < ?");
      expect(q.vars.at(-1)).toEqual(new Date(to));
      expect(q.vars).toHaveLength((q.sql.match(/\?/g) || []).length);
    }
  });

  it("count only the jobs the caller may see", async () => {
    Object.assign(visible, { sql: "(j.user=?)", params: ["ann"], all: false });
    await describeStatistics({}, undefined);
    expect(queries).toHaveLength(4);
    for (const q of queries) {
      expect(q.sql).toContain("AND (j.user=?)");
      expect(q.vars.at(-1)).toBe("ann");
      expect(q.vars).toHaveLength((q.sql.match(/\?/g) || []).length);
    }
  });
});

describe("the host changes", () => {
  const row = (id, host = "web1") => ({ job_id: id, root_id: 7, host, at: "1798061588.5", form: "Deploy", user: "ann", user_type: "ldap" });

  it("have the tasks of the job and host, and who approved its main job", async () => {
    answers = [
      ["AS last_event", [row(8), row(8, "web2")]],
      ["AS module", [{ job_id: 8, host: "web1", task: "Install", module: "apt", time: "1798061588.5" }, { job_id: 8, host: "web2", task: "Start", module: null, time: null }]],
      ["approval_votes", [{ job_id: 7, user: "bob", user_type: "local" }]],
    ];
    const out = await describeHostChanges({}, undefined);
    expect(out.more).toBe(false);
    expect(out.changes[0]).toMatchObject({ job_id: 8, host: "web1", at: "2026-12-23T21:33:08.500Z", approvers: ["bob (local)"], tasks: [{ task: "Install", module: "apt" }] });
    expect(out.changes[1].tasks).toEqual([{ task: "Start", module: null, at: null }]);
    expect(queries[0].sql).toContain("COALESCE(j.check_mode, 0) = 0");
  });

  it("say when there are more than the rows given", async () => {
    answers = [["AS last_event", Array.from({ length: MAX_ROWS + 1 }, (_, i) => row(i + 1))]];
    const out = await describeHostChanges({}, undefined);
    expect(out.more).toBe(true);
    expect(out.changes).toHaveLength(MAX_ROWS);
  });
});

describe("the host failures", () => {
  const event = (type, host, more = {}) => ({ job_id: 8, type, host, task: "Install", time: "1798061588.5", data: { msg: "no such package", action: "apt" }, ...more });

  it("give the reason of a task, what the command itself said before that it failed", () => {
    expect(failureReason({ msg: "Task failed: Action failed: No\n space" })).toBe("No space");
    expect(failureReason({ msg: "The command exited with a non-zero return code.", rc: 2, stderr: "one\nls: no such file\n" })).toBe("ls: no such file");
    expect(failureReason({ msg: "non-zero return code", rc: 1, stderr: "" })).toBe("non-zero return code (rc=1)");
    expect(failureReason({ msg: ["a", "b"] })).toBe('["a","b"]');
    expect(failureReason({ msg: "x".repeat(500) })).toHaveLength(301);
    expect(failureReason(null)).toBe("");
  });

  it("leave out what the playbook ignored, and the hosts it rescued", () => {
    const out = failedTasks([
      event("failed", "web1", { task: "Try" }),
      event("ignored", "web1", { data: null }),
      event("failed", "web1"),
      event("failed", "web2"),
      event("unreachable", "web3", { data: { msg: "refused" } }),
      event("stats", null, { data: { web1: { failures: 1, ignored: 1 }, web2: { failures: 0, rescued: 1 }, web3: { unreachable: 1 } } }),
    ]);
    expect([...out.keys()]).toEqual(["web1", "web3"]);
    expect(out.get("web1")).toEqual([{ task: "Install", module: "apt", error: "no such package", unreachable: false, at: "2026-12-23T21:33:08.500Z" }]);
    expect(out.get("web3")[0]).toMatchObject({ error: "refused", unreachable: true });
  });

  it("say of a loop why its first failed item did", () => {
    const out = failedTasks([event("item", "web1"), event("item", "web1", { data: { msg: "second" } }), event("failed", "web1", { data: { msg: "One or more items failed" } })]);
    expect(out.get("web1")[0].error).toBe("no such package");
  });

  it("are a row per job and host, one with nothing left is none", async () => {
    const row = (host) => ({ job_id: 8, root_id: 7, host, at: "1798061588.5", form: "Deploy", user: "ann", user_type: "ldap" });
    const stored = [event("failed", "web1"), event("failed", "web2"), event("stats", null, { data: { web1: { failures: 1 }, web2: { failures: 0, rescued: 1 } } })];
    answers = [
      ["AS last_event", [row("web1"), row("web2")]],
      ["e.data LIKE", stored.map((e) => ({ ...e, data: JSON.stringify(e.data) }))],
    ];
    const out = await describeHostFailures({}, undefined);
    expect(out.failures).toHaveLength(1);
    expect(out.failures[0]).toMatchObject({ job_id: 8, host: "web1", form: "Deploy", tasks: [{ task: "Install", error: "no such package" }] });
    expect(queries[0].sql).toContain("i.type = 'ignored'");
  });
});

describe("the deliveries", () => {
  it("are kept without the message, the reason cut to its column", async () => {
    await NotificationDelivery.record({ channel: "ops", type: "mail", event: "status", jobId: 8, recipients: ["a@x", "", "b@x"], outcome: "failed", error: "e".repeat(2000) });
    const insert = queries.find((q) => q.sql.startsWith("INSERT"));
    expect(insert.vars.slice(0, 6)).toEqual(["ops", "mail", "status", 8, 8, "a@x, b@x"]);
    expect(insert.vars.at(-1)).toHaveLength(1000);
    // the old ones go, once a day at most
    await NotificationDelivery.record({ channel: "ops", outcome: "sent" });
    expect(queries.filter((q) => q.sql.startsWith("DELETE"))).toHaveLength(1);
  });

  it("never fail what they are about", async () => {
    answers = [["INSERT", new Error("gone")]];
    await expect(NotificationDelivery.record({ outcome: "sent" })).resolves.toBeUndefined();
  });

  it("of a job that is gone are for who sees every job only", async () => {
    answers = [["notification_deliveries", [{ id: 1, job_exists: 0 }]]];
    expect((await describeDeliveries({}, undefined)).deliveries).toEqual([{ id: 1, job_exists: false }]);
    expect(queries[0].sql).not.toContain("1=1");
    Object.assign(visible, { sql: "(j.user=?)", params: ["ann"], all: false });
    await describeDeliveries({}, undefined);
    expect(queries[1].sql).toContain("AND (j.user=?)");
  });
});

describe("the latest failures", () => {
  const job = (id, form) => ({ id, form, end: "2026-12-26T10:00:00.000Z", user: "ann", user_type: "ldap" });

  it("the main jobs, each with why : its failed task, its step's, else its last error", async () => {
    const event = (job_id, msg) => ({ job_id, type: "failed", host: "web01", task: "Install", time: 1, data: JSON.stringify({ msg }) });
    answers = [
      ["j.status = 'failed'", [job(9, "Deploy"), job(7, "Patch"), job(5, "Report")]],
      ["parent_id IN", [{ id: 8, parent_id: 7 }]],
      ["`job_events`", [event(9, "No package nginx"), event(8, "Disk full")]],
      ["`job_output`", [{ output: "\x1b[31m[WARNING]: old\n[ERROR]: Runner 'awx' is disabled : runner: <name>\x1b[0m\n" }]],
    ];
    const out = await describeLatestFailures({});
    expect(out.map((j) => j.hosts)).toEqual([["web01"], ["web01"], []]);
    expect(out.map((j) => [j.id, j.error])).toEqual([[9, "No package nginx"], [7, "Disk full"], [5, "Runner 'awx' is disabled : runner: <name>"]]);
    // five at most, the last ones first ; the output read only where no task says it
    const list = queries.find((q) => q.sql.includes("j.status = 'failed'"));
    expect(list.sql).toContain("j.parent_id IS NULL");
    expect(list.sql).toContain("ORDER BY j.end DESC");
    expect(list.vars).toEqual([5]);
    expect(queries.filter((q) => q.sql.includes("`job_output`")).map((q) => q.vars)).toEqual([[5]]);
  });

  it("those the caller may see only ; none, nothing more is read", async () => {
    Object.assign(visible, { sql: "(j.user=?)", params: ["ann"], all: false });
    expect(await describeLatestFailures({}, 3)).toEqual([]);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain("AND (j.user=?) ORDER BY");
    expect(queries[0].vars).toEqual(["ann", 3]);
  });
});
