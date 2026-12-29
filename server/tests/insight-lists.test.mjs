// Observability > Insights, its lists : the changes and the failures by job and host, the changes with
// their approvers, and the notifications kept (lib/insightLists.js, models/notificationDelivery.model.js).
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

const { deliveriesKeptSince, describeHostChanges, describeHostFailures, describeDeliveries, MAX_ROWS } = await import("../src/lib/insightLists.js");
const { default: NotificationDelivery } = await import("../src/models/notificationDelivery.model.js");

beforeEach(() => {
  queries.length = 0;
  answers = [];
  Object.assign(visible, { sql: "1=1", params: [], all: true });
});

describe("the period", () => {
  const day = 24 * 60 * 60 * 1000;
  const ago = (days) => new Date(Date.now() - days * day).toISOString();
  const kept = appConfig.jobRetentionDays;
  afterEach(() => { appConfig.jobRetentionDays = kept; });

  it("is the deliveries' own time, and the jobs' too for who does not see them all", async () => {
    appConfig.jobRetentionDays = 0;
    answers = [["MIN(created_at)", [{ at: ago(200) }]], ["MIN(start)", [{ at: ago(10) }]]];
    expect(Math.round((Date.now() - Date.parse(await deliveriesKeptSince({}))) / day)).toBe(90);
    Object.assign(visible, { sql: "(j.user=?)", params: ["ann"], all: false });
    expect(Math.round((Date.now() - Date.parse(await deliveriesKeptSince({}))) / day)).toBe(10);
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
    expect((await describeDeliveries({}, undefined)).notifications).toEqual([{ id: 1, job_exists: false }]);
    expect(queries[0].sql).not.toContain("1=1");
    Object.assign(visible, { sql: "(j.user=?)", params: ["ann"], all: false });
    await describeDeliveries({}, undefined);
    expect(queries[1].sql).toContain("AND (j.user=?)");
  });
});
