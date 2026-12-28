// The runners and the builders kept by the hour (lib/capacityHistory.js, models/runnerHour.model.js)
import { describe, it, expect, vi, beforeEach } from "vitest";
import appConfig from "./__mocks__/app.config.js";

const db = vi.hoisted(() => ({ do: vi.fn(async () => []) }));
const states = vi.hoisted(() => ({ list: [] }));
vi.mock("../src/models/db.model.js", () => ({ default: db }));
vi.mock("../src/lib/topology.js", () => ({ describeTopology: async () => ({ runners: [], builders: [] }), runnerStates: async () => states.list }));
const { describeCapacityHours, keepMinute, startCapacityHistory } = await import("../src/lib/capacityHistory.js");

const MINUTE = Date.parse("2026-12-27T10:42:00Z");
const runner = (name, more = {}) => ({ name, kind: "runners", claims: true, enabled: true, down: false, maxJobs: 4, ...more });
const sample = (seconds, jobs) => ({ at: new Date(MINUTE - 60000 + seconds * 1000).toISOString(), jobs: new Map(Object.entries(jobs)) });
// the rows of the last insert : its values, a row's at a time
const kept = () => {
  const values = db.do.mock.calls.at(-1)[1];
  return Array.from({ length: values.length / 11 }, (_, i) => values.slice(i * 11, (i + 1) * 11));
};

beforeEach(() => {
  db.do.mockReset();
  db.do.mockResolvedValue([]);
  states.list = [runner("a")];
});

describe("a minute", () => {
  it("is the average and the most of its samples, for each one and all together", async () => {
    states.list = [runner("a"), runner("b", { maxJobs: 2 }), runner("forge", { kind: "builders", down: true, maxJobs: null })];
    await keepMinute([sample(0, { a: { jobs: 6, unclaimed: 2 } }), sample(15, { a: { jobs: 2, unclaimed: 0 }, b: { jobs: 2, unclaimed: 0 } })], MINUTE);
    const hour = new Date("2026-12-27T10:00:00Z");
    // hour, kind, runner, running, highest, highest at, waiting, waited, down, slots, minute
    expect(kept()).toEqual([
      [hour, "runners", "", 4, 4, new Date(MINUTE - 60000), 2, 1, null, 6, new Date(MINUTE)],
      [hour, "runners", "a", 3, 4, new Date(MINUTE - 60000), 2, 1, 0, 4, new Date(MINUTE)],
      [hour, "runners", "b", 1, 2, new Date(MINUTE - 45000), 0, 0, 0, 2, new Date(MINUTE)],
      [hour, "builders", "", 0, 0, new Date(MINUTE - 60000), 0, 0, null, null, new Date(MINUTE)],
      [hour, "builders", "forge", 0, 0, new Date(MINUTE - 60000), 0, 0, 1, null, new Date(MINUTE)],
    ]);
  });

  it("another product's jobs all run ; one turned off counts only with jobs on it", async () => {
    states.list = [runner("awx", { claims: false, down: null, maxJobs: null }), runner("off", { enabled: false }), runner("last", { enabled: false })];
    await keepMinute([sample(0, { awx: { jobs: 3, unclaimed: 3 }, last: { jobs: 1, unclaimed: 0 } })], MINUTE);
    expect(kept().map((row) => row.slice(2, 5))).toEqual([["", 4, 4], ["awx", 3, 3], ["last", 1, 1]]);
  });

  it("is kept once, whichever nodes count it", async () => {
    await keepMinute([sample(0, {})], MINUTE);
    const [sql] = db.do.mock.calls[0];
    expect(sql).toContain("minutes = IF(VALUES(last_at) > last_at, minutes + 1, minutes)");
    // what the others compare with goes last
    expect(sql).toMatch(/last_at = GREATEST\(last_at, VALUES\(last_at\)\)$/);
    expect(sql.indexOf("running_highest_at = ")).toBeLessThan(sql.indexOf("running_highest = "));
  });

  it("without a sample or a runner is none", async () => {
    await keepMinute([], MINUTE);
    states.list = [];
    await keepMinute([sample(0, {})], MINUTE);
    expect(db.do).not.toHaveBeenCalled();
  });
});

describe("the hours", () => {
  it("have the jobs that ended in them, also those before it was kept", async () => {
    db.do.mockImplementation(async (sql) =>
      sql.includes("runner_hours")
        ? [{ hour: new Date("2026-12-27T10:00:00Z"), kind: "runners", runner: "a", minutes: 60, running_sum: 90, running_highest: 4, running_highest_at: new Date(MINUTE), waiting_highest: 2, waiting_minutes: 5, down_minutes: null, max_jobs: 4 }]
        : [
            { hour: 1, runner: "a", builder: 0, outcome: "succeeded", jobs: "3" },
            { hour: 1, runner: "gone", builder: 0, outcome: "failed", jobs: "1" },
            { hour: 0, runner: "forge", builder: 1, outcome: "aborted", jobs: "2" },
          ]
    );
    // (the hour the period starts in, whole)
    const { hours } = await describeCapacityHours(new Date(Date.now() - 1000).toISOString());
    expect(hours).toHaveLength(6);
    const start = db.do.mock.calls[0][1][0];
    expect(start.getTime() % 3600000).toBe(0);
    const found = (kind, name) => hours.filter((h) => h.kind === kind && h.runner === name);
    expect(found("builders", "")).toMatchObject([{ at: start.toISOString(), minutes: 0, highestAt: null, aborted: 2, succeeded: 0 }]);
    expect(found("runners", "")).toMatchObject([{ succeeded: 3, failed: 1 }]);
    expect(found("runners", "a")[0]).toMatchObject({ average: 1.5, highest: 4, waiting: 2, waitingMinutes: 5, downMinutes: null, maxJobs: 4 });
  });

  it("go back 92 days at most", async () => {
    await describeCapacityHours("2020-01-01T00:00:00Z");
    expect(Date.now() - db.do.mock.calls[0][1][0].getTime()).toBeLessThan(92.1 * 24 * 3600000);
  });
});

describe("the observability switched off", () => {
  it("keeps nothing ; the old hours still go", async () => {
    vi.useFakeTimers();
    try {
      appConfig.showObservability = false;
      startCapacityHistory();
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
      expect(db.do.mock.calls.map(([sql]) => sql.split(" ")[0])).toEqual(["DELETE"]);
      // on again : counted four times a minute, kept once
      db.do.mockClear();
      delete appConfig.showObservability;
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
      const said = db.do.mock.calls.map(([sql]) => sql.split(" ")[0]);
      expect(said.filter((word) => word === "INSERT")).toHaveLength(2);
      expect(said.filter((word) => word === "SELECT").length).toBeGreaterThanOrEqual(7);
    } finally {
      delete appConfig.showObservability;
      vi.useRealTimers();
    }
  });
});
