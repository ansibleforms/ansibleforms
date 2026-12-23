// The instance at a glance (lib/summary.js) and its jobs (Job.summary)
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const queries = [];
// a form's line, as MySQL answers it : its sums and averages as text
const form = (name, runs, failed, more) => ({
  form: name, runs, failed: String(failed), last_job: 1, last_end: null, last_failed_job: null, last_failed: null,
  timed: "0", average: null, longest: null, longest_job: null, last_timed: null, ...more,
});
let topology;
let disk;
let repositories;
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      if (/`repositories`/.test(sql)) return repositories(sql);
      queries.push({ sql, params });
      if (/GROUP BY status/.test(sql)) return [{ status: "running", count: 2 }, { status: "failed", count: "1" }];
      if (/GROUP BY user/.test(sql)) return [
        { user: "ann", type: "local", id: 3, directory_id: null, description: "On call", runs: "5", failed: "2", last_end: "2026-12-23" },
        { user: "bob", type: "ldap", id: null, directory_id: 8, description: null, runs: "1", failed: "0", last_end: null },
      ];
      if (/GROUP BY form/.test(sql)) return [
        form("Often", 9, 1, { last_job: 7, last_end: "2026-12-23", last_failed_job: 5, last_failed: "2026-12-20" }),
        form("Slow", 2, 0, { timed: "2", average: "90.5000", longest: "120", longest_job: "4", last_timed: "2026-12-21" }),
        form("Broken", 4, 4, { last_failed_job: 6, last_failed: "2026-12-22" }),
      ];
      return [];
    },
  },
}));
vi.mock("../src/lib/topology.js", () => ({ describeTopology: () => topology() }));
vi.mock("../src/lib/resources.js", async (original) => ({ ...(await original()), readDisk: () => disk() }));

const { default: Job } = await import("../src/models/job.model.js");
const { describeSummary, dayStart } = await import("../src/lib/summary.js");

const admin = { username: "admin", type: "local", roles: ["admin"], options: {} };
const owner = { username: "owner", type: "ldap", roles: ["ops"], options: { showSettings: true } };
const runner = (id, name, state, kind = "rte") => ({ id, name, kind, state, connection: state, uri: "https://secret" });

beforeEach(() => {
  queries.length = 0;
  topology = async () => ({
    runners: [runner(1, "a", "down"), runner(2, "b", "connected"), runner(3, "c", "off")],
    builders: [runner(4, "d", "pending", "builder")],
  });
  disk = async () => ({ usedPercent: 90 });
  repositories = () => [];
});

describe("the summary's jobs", () => {
  test("the main jobs only, counted per status, a status without any 0", async () => {
    const out = await Job.summary(admin, new Date());
    expect(out.today).toEqual({ running: 2, approve: 0, success: 0, warning: 0, failed: 1 });
    // run the most ; failed the most, one that never did none ; the slowest, one that never went well none
    expect(out.topForms.map((f) => f.form)).toEqual(["Often", "Broken", "Slow"]);
    expect(out.topForms[0]).toEqual({ form: "Often", runs: 9, failed: 1, lastJob: 7, lastEnd: "2026-12-23" });
    expect(out.failingForms).toEqual([
      { form: "Broken", runs: 4, failed: 4, lastFailedJob: 6, lastFailed: "2026-12-22" },
      { form: "Often", runs: 9, failed: 1, lastFailedJob: 5, lastFailed: "2026-12-20" },
    ]);
    expect(out.slowForms).toEqual([{ form: "Slow", runs: 2, average: 91, longest: 120, longestJob: 4, lastEnd: "2026-12-21" }]);
    expect(out.topUsers).toEqual([
      { user: "ann", type: "local", id: 3, known: true, description: "On call", runs: 5, failed: 2, lastEnd: "2026-12-23" },
      { user: "bob", type: "ldap", id: null, known: true, description: "", runs: 1, failed: 0, lastEnd: null },
    ]);
    // a schedule is no user
    expect(queries.find((q) => /GROUP BY user/.test(q.sql)).sql).toContain("<>'schedule'");
    expect(queries).toHaveLength(3);
    // an image's build runs no form
    for (const q of queries.slice(1)) expect(q.sql).toContain("<>'build'");
    for (const q of queries) expect(q.sql).toContain("parent_id IS NULL");
  });

  test("who does not see every job : their own, and those they may approve", async () => {
    await Job.summary(owner, new Date());
    const jobs = queries.filter((q) => /FROM AnsibleForms.`jobs`/.test(q.sql));
    expect(jobs).toHaveLength(3);
    for (const q of jobs) {
      expect(q.sql).toContain("user=? AND user_type=?");
      expect(q.params).toEqual(expect.arrayContaining(["owner", "ldap", "ops"]));
      // every placeholder has its value
      expect(q.params).toHaveLength(q.sql.split("?").length - 1);
    }
  });
});

describe("the summary", () => {
  test("the runners to look at, one turned off is none ; the disk nearly full", async () => {
    const out = await describeSummary(admin);
    expect(out.runners).toEqual({
      checking: false,
      down: [{ id: 1, name: "a", kind: "rte" }],
      pending: [{ id: 4, name: "d", kind: "builder" }],
    });
    expect(out.disk).toEqual({ usedPercent: 90, high: true });
  });

  test("the repositories whose last pull or push failed, one turned off is none", async () => {
    let read;
    repositories = (sql) => { read = sql; return [
      { id: 3, name: "forms", pull_status: "failed", push_status: "failed" },
      { id: 5, name: "vars", pull_status: "success", push_status: "failed" },
    ]; };
    expect((await describeSummary(admin)).repositories).toEqual({
      pull: [{ id: 3, name: "forms" }],
      push: [{ id: 3, name: "forms" }, { id: 5, name: "vars" }],
    });
    expect(read).toContain("(pull_status = 'failed' OR push_status = 'failed') AND");
    expect(read).toContain("COALESCE(enabled, 1) = 1");
  });

  test("a part that cannot be read is left out", async () => {
    topology = async () => { throw new Error("no nodes"); };
    disk = async () => null;
    repositories = () => { throw new Error("no table"); };
    const out = await describeSummary(admin);
    expect(out).toMatchObject({ runners: null, repositories: null, disk: null, today: { running: 2 } });
  });

  test("the day starts when the page says, within the last day", () => {
    const now = Date.parse("2026-12-23T10:00:00Z");
    expect(dayStart("2026-12-22T23:00:00Z", now).toISOString()).toBe("2026-12-22T23:00:00.000Z");
    for (const wrong of [undefined, "x", "2026-12-01T00:00:00Z", "2026-12-24T00:00:00Z"]) {
      expect(dayStart(wrong, now).toISOString()).toBe("2026-12-22T10:00:00.000Z");
    }
  });
});
