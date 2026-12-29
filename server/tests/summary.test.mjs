// The instance at a glance (lib/summary.js) and its jobs (Job.summary)
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const queries = [];
let topology;
let disk;
let repositories;
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      if (/`repositories`/.test(sql)) return repositories(sql);
      queries.push({ sql, params });
      if (/GROUP BY status/.test(sql)) return [{ status: "running", count: 2 }, { status: "failed", count: "1" }];
      if (/ORDER BY/.test(sql)) return [{ id: 9, form: "Deploy", status: params[0] }];
      return [];
    },
  },
}));
vi.mock("../src/lib/topology.js", () => ({ describeTopology: () => topology() }));
vi.mock("../src/lib/resources.js", async (original) => ({ ...(await original()), readDisk: () => disk() }));

const { default: Job } = await import("../src/models/job.model.js");
const { describeSummary, dayStart, askedPeriod } = await import("../src/lib/summary.js");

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
    const since = new Date();
    const out = await Job.summary(admin, since);
    expect(out.today).toEqual({ running: 2, paused: 0, approve: 0, success: 0, warning: 0, failed: 1 });
    // the jobs behind each count ; a status without any is not read
    const job = (status) => [{ id: 9, form: "Deploy", status }];
    expect(out.jobs).toEqual({ running: job("running"), paused: [], approve: [], success: [], failed: job("failed") });
    expect(queries).toHaveLength(3);
    for (const q of queries) expect(q.sql).toContain("parent_id IS NULL");
    // those that ended : today's only, as counted
    const list = (status) => queries.find((q) => q.params[0] === status);
    expect(list("failed").params).toEqual(["failed", since]);
    expect(list("failed").sql).toContain("end >= ?");
    expect(list("running").params).toEqual(["running"]);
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

  test("a period that is over : the jobs that ended in it only, the system as it is now", async () => {
    const [from, to] = ["2026-11-02T23:00:00.000Z", "2026-11-03T23:00:00.000Z"];
    const out = await describeSummary(admin, from, to);
    expect(out).toMatchObject({ since: from, today: { failed: expect.any(Number) } });
    expect(out.disk).not.toBeNull();
    const latest = queries.find((q) => /j\.status = 'failed'/.test(q.sql));
    expect(latest.sql).toContain("j.end >= ? AND j.end < ?");
    const count = queries.find((q) => /GROUP BY status/.test(q.sql));
    expect(count.sql).not.toContain("'running'");
    expect(count.sql).toContain("end >= ? AND end < ?");
    expect(count.params.slice(0, 2)).toEqual([new Date(from), new Date(to)]);
    const failed = queries.find((q) => q.params[0] === "failed");
    expect(failed.params.slice(0, 3)).toEqual(["failed", new Date(from), new Date(to)]);
  });

  test("a period asked for : a year at most, ending after it starts", () => {
    expect(askedPeriod("2026-11-02T00:00:00Z", undefined)).toBeNull();
    expect(askedPeriod("2026-11-02T00:00:00Z", "2026-11-01T00:00:00Z")).toBeNull();
    expect(askedPeriod("2024-11-02T00:00:00Z", "2026-11-05T00:00:00Z")).toBeNull();
    expect(askedPeriod("2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z")).not.toBeNull();
  });

  test("the period starts when the page says, within the last year", () => {
    const now = Date.parse("2026-12-23T10:00:00Z");
    expect(dayStart("2026-12-22T23:00:00Z", now).toISOString()).toBe("2026-12-22T23:00:00.000Z");
    for (const wrong of [undefined, "x", "2025-12-01T00:00:00Z", "2026-12-24T00:00:00Z"]) {
      expect(dayStart(wrong, now).toISOString()).toBe("2026-12-22T10:00:00.000Z");
    }
  });
});
