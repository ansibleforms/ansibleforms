// The History button of a form (lib/formHistory.js) : its usual time, how often it succeeds and its
// last runs.
import { describe, it, expect, beforeEach, vi } from "vitest";

const queries = [];
let answers = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: vi.fn(async (sql, vars) => {
      queries.push({ sql, vars });
      const hit = answers.find(([part]) => sql.includes(part));
      return hit ? hit[1] : [];
    }),
  },
}));
const visible = { sql: "(j.user=?)", params: ["ann"], all: false };
vi.mock("../src/models/job.model.js", () => ({ visibleJobs: vi.fn(async () => visible) }));

// the shared stub every import of the config is given (vitest.config.js)
const { default: config } = await import("./__mocks__/app.config.js");
const { describeFormHistory, median } = await import("../src/lib/formHistory.js");

const run = (id, whole, more = {}) => ({ id, job_type: "ansible", paused: 0, approved: 0, whole, since_vote: null, ...more });
const usualOf = async (runs, waits = []) => {
  answers = [["AS whole", runs], ["AS waited", waits]];
  return (await describeFormHistory({ options: {} }, "Deploy")).usual;
};

beforeEach(() => {
  queries.length = 0;
  answers = [];
  config.jobRetentionDays = 200;
});

describe("the middle one", () => {
  it("is not moved by a job that got stuck, and is the mean of two for an even count", () => {
    expect(median([360, 300, 5400, 420, 360])).toBe(360);
    expect(median([10, 20])).toBe(15);
    expect(median([])).toBeNull();
  });
});

describe("the usual time", () => {
  it("shows from the first run on, and not before", async () => {
    expect(await usualOf([])).toBeNull();
    expect(await usualOf([run(1, 42)])).toBe(42);
  });

  it("leaves out the time paused and waited for a runner, its steps' with it", async () => {
    expect(await usualOf([run(1, 100, { paused: 30 })], [{ id: 1, waited: "20" }])).toBe(50);
    // a workflow's nodes may wait side by side : not taken off
    expect(await usualOf([run(1, 100, { job_type: "workflow" })], [{ id: 1, waited: 80 }])).toBe(100);
  });

  it("counts an approved run from its approval, and leaves out one that cannot tell", async () => {
    expect(await usualOf([run(1, 9000, { approved: 1, since_vote: 60 })])).toBe(60);
    // timed out, so no vote says when it went on ; a workflow's own approvals
    expect(await usualOf([run(1, 9000, { approved: 1 })])).toBeNull();
    expect(await usualOf([run(1, 9000, { job_type: "workflow", approved: 1, since_vote: 60 })])).toBeNull();
  });
});

describe("the history", () => {
  it("counts every user's runs, and lists those the caller may see", async () => {
    answers = [["AS runs", [{ runs: 33, succeeded: "32" }]], ["ran_before_pause", [{ id: 9 }]]];
    expect(await describeFormHistory({ options: {} }, "Deploy")).toEqual({ usual: null, days: 200, runs: 33, succeeded: 32, last: [{ id: 9 }] });
    expect(queries.find((q) => q.sql.includes("AS runs")).vars).toEqual(["Deploy", 200]);
    expect(queries.find((q) => q.sql.includes("ran_before_pause")).vars).toEqual(["Deploy", "ann", 5]);
  });

  it("counts every run when jobs are kept for ever", async () => {
    config.jobRetentionDays = 0;
    expect((await describeFormHistory({ options: {} }, "Deploy")).days).toBe(0);
    expect(queries.find((q) => q.sql.includes("AS runs")).vars).toEqual(["Deploy"]);
  });

  it("lists none for a role without the jobs", async () => {
    answers = [["ran_before_pause", [{ id: 9 }]]];
    expect((await describeFormHistory({ options: { showJobs: false } }, "Deploy")).last).toEqual([]);
    expect(queries.some((q) => q.sql.includes("ran_before_pause"))).toBe(false);
  });
});
