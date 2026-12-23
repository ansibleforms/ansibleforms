// The header's bell counts the repositories whose last pull failed and those whose last push
// failed (Repository.countFailed), and a repository's state written tells the browsers
// (the 'repositories' live event).
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const queries = [];
let answer = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      queries.push({ sql, params });
      return answer;
    },
  },
}));
const published = [];
vi.mock("../src/lib/liveEvents.js", () => ({ publish: (name) => published.push(name) }));

const { default: Repository } = await import("../src/models/repository.model.js");

beforeEach(() => {
  queries.length = 0;
  published.length = 0;
});

describe("Repository.countFailed", () => {
  test("counts the failed pulls and the failed pushes apart", async () => {
    answer = [{ pull: "2", push: "1" }];
    expect(await Repository.countFailed()).toEqual({ pull: 2, push: 1 });
    expect(queries[0].sql).toContain("pull_status = 'failed'");
    expect(queries[0].sql).toContain("push_status = 'failed'");
    // one turned off is none
    expect(queries[0].sql).toContain("COALESCE(enabled, 1) = 1");
  });

  test("no repository : zero of each", async () => {
    answer = [{ pull: null, push: null }];
    expect(await Repository.countFailed()).toEqual({ pull: 0, push: 0 });
    answer = [];
    expect(await Repository.countFailed()).toEqual({ pull: 0, push: 0 });
  });
});

describe("Repository.writeState", () => {
  test("tells the browsers the repositories changed", async () => {
    answer = [];
    await Repository.writeState("update AnsibleForms.`repositories` set pull_status = 'failed' where name = ?", ["r"], { name: "r" });
    expect(published).toEqual(["repositories"]);
  });
});
