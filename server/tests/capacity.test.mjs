// The jobs each runner runs out of its slots, and those waiting for one (lib/capacity.js)
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";

let topology;
let open;
vi.mock("../src/lib/topology.js", () => ({ describeTopology: async () => topology }));
vi.mock("../src/models/db.model.js", () => ({
  default: { do: async () => open },
}));
const { describeCapacity, sample, samplesSince, KEPT_MS } = await import("../src/lib/capacity.js");

const runner = (name, more = {}) => ({
  id: name, name, description: null, kind: "rte", mode: "outbound", state: "connected", connection: "connected", enabled: true, maxJobs: 10, ...more,
});
const one = async (name) => (await describeCapacity()).runners.find((r) => r.name === name);

describe("the runners' capacity", () => {
  beforeEach(() => {
    topology = { runners: [runner("a")], builders: [] };
    open = [];
  });

  test("12 jobs on 10 slots : 10 running, 2 waiting, full", async () => {
    open = [{ runner: "a", jobs: 12, unclaimed: "2" }];
    const a = await one("a");
    assert.deepEqual([a.running, a.waiting, a.maxJobs, a.full], [10, 2, 10, true]);
  });

  test("another product's jobs have no host : all running, no slots known", async () => {
    topology.runners = [runner("awx", { kind: "awx", mode: null, maxJobs: null })];
    open = [{ runner: "awx", jobs: 3, unclaimed: "3" }];
    const awx = await one("awx");
    assert.deepEqual([awx.running, awx.waiting, awx.full, awx.unlimited], [3, 0, false, false]);
  });

  test("no limit is not the same as not known", async () => {
    topology.runners = [runner("free", { maxJobs: null }), runner("gone", { maxJobs: null, state: "down", connection: "down" })];
    assert.equal((await one("free")).unlimited, true);
    assert.equal((await one("gone")).unlimited, false);
  });

  test("one turned off shows only while jobs are on it, one waiting for approval never", async () => {
    topology.runners = [runner("off", { state: "off", enabled: false }), runner("new", { state: "pending" })];
    assert.deepEqual((await describeCapacity()).runners, []);
    open = [{ runner: "off", jobs: 1, unclaimed: "0" }];
    assert.deepEqual((await describeCapacity()).runners.map((r) => r.name), ["off"]);
  });

  test("the builders after the runners", async () => {
    topology.builders = [runner("b", { kind: "builder" })];
    const { runners } = await describeCapacity();
    assert.deepEqual(runners.map((r) => r.name), ["a", "b"]);
  });

  test("the samples since a moment ; the older ones gone", async () => {
    vi.useFakeTimers();
    try {
      const start = Date.now();
      open = [{ runner: "a", jobs: 4, unclaimed: "1" }];
      await sample();
      assert.deepEqual(samplesSince(start).map((s) => s.jobs.get("a")), [{ jobs: 4, unclaimed: 1 }]);
      vi.advanceTimersByTime(KEPT_MS + 1000);
      assert.deepEqual(samplesSince(Date.now()), []);
      open = [];
      await sample();
      assert.equal(samplesSince(start).length, 1);
    } finally {
      vi.useRealTimers();
    }
  });
});
