// The header's bell counts the paused jobs the user sees under Jobs > Paused : the main jobs (a
// multistep job's steps are not counted on their own), every one for who sees every job (an
// admin, or showAllJobLogs), else only the user's own.
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// the queries the model ran, with their values ; each answers a count of 3
const queries = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      queries.push({ sql, params });
      return [{ count: 3 }];
    },
  },
}));

const { default: Job } = await import("../src/models/job.model.js");

const owner = { username: "owner", type: "ldap", roles: ["public"], options: {} };
const admin = { username: "admin", type: "local", roles: ["admin"], options: {} };
const watcher = { username: "w", type: "local", roles: ["public"], options: { showAllJobLogs: true } };

beforeEach(() => {
  queries.length = 0;
});

describe("Job.countPaused", () => {
  test("a user counts their own paused main jobs", async () => {
    expect(await Job.countPaused(owner)).toBe(3);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain("status='paused'");
    expect(queries[0].sql).toContain("parent_id IS NULL");
    expect(queries[0].sql).toContain("user=? AND user_type=?");
    expect(queries[0].params).toEqual(["owner", "ldap"]);
  });

  test("an admin counts every paused main job", async () => {
    expect(await Job.countPaused(admin)).toBe(3);
    expect(queries[0].sql).not.toContain("user=?");
    expect(queries[0].sql).toContain("parent_id IS NULL");
    expect(queries[0].params).toEqual([]);
  });

  test("a user who sees every job's log counts every paused main job", async () => {
    expect(await Job.countPaused(watcher)).toBe(3);
    expect(queries[0].sql).not.toContain("user=?");
  });

  test("no user, or one without a name, counts nothing and reads nothing", async () => {
    expect(await Job.countPaused(null)).toBe(0);
    expect(await Job.countPaused({ type: "local", roles: [], options: {} })).toBe(0);
    expect(queries).toHaveLength(0);
  });
});
