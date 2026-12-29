// The processor, the memory and the requests kept by the hour (lib/usageHistory.js, models/usageHour.model.js)
import { describe, it, expect, vi, beforeEach } from "vitest";
import appConfig from "./__mocks__/app.config.js";

const db = vi.hoisted(() => ({ do: vi.fn(async () => []) }));
vi.mock("../src/models/db.model.js", () => ({ default: db }));
const { averageOf, describeRequestHours, describeRequestNames, describeResourceHours, keepRequests, startUsageHistory } = await import("../src/lib/usageHistory.js");
const { createCounter, takeRequests } = await import("../src/lib/requestCounts.js");
const { default: UsageHour, HOUR_MS } = await import("../src/models/usageHour.model.js");

beforeEach(() => {
  takeRequests();
  db.do.mockReset();
  db.do.mockResolvedValue([]);
});

describe("the requests by the hour", () => {
  it("are added up by way and name, with their failures and their time", () => {
    const counter = createCounter("in");
    const [a, b, c] = [{}, {}, {}];
    counter.begin(a, "/x");
    counter.begin(b, "/x");
    counter.begin(c, "/y");
    counter.end(a, { failed: true });
    counter.end(b, { timed: false });
    const rows = takeRequests();
    expect(rows).toMatchObject([
      { way: "in", name: "/x", requests: 2, failed: 1, ended: 1 },
      { way: "in", name: "/y", requests: 1, failed: 0, ended: 0, ms: 0, highest: 0 },
    ]);
    expect(rows[0].hour % HOUR_MS).toBe(0);
    expect(takeRequests()).toEqual([]);
  });

  it("with the slowest one, also of those not kept", async () => {
    vi.useFakeTimers({ now: HOUR_MS * 1000, toFake: ["Date", "performance"] });
    const counter = createCounter("in");
    const took = (ms) => {
      const request = {};
      counter.begin(request, "/slow");
      vi.advanceTimersByTime(ms);
      counter.end(request);
    };
    took(30);
    took(90);
    db.do.mockRejectedValueOnce(new Error("gone"));
    await expect(keepRequests()).rejects.toThrow("gone");
    took(20);
    expect(takeRequests()).toMatchObject([{ requests: 3, ended: 3, ms: 140, highest: 90 }]);
    vi.useRealTimers();
  });

  it("beyond a hundred names in an hour, count without theirs, also once some were kept", () => {
    vi.useFakeTimers({ now: HOUR_MS * 1000 });
    const counter = createCounter("out");
    for (let i = 0; i < 100; i++) counter.begin({}, `host${i}`);
    takeRequests();
    for (let i = 98; i < 103; i++) counter.begin({}, `host${i}`);
    expect(takeRequests().map((r) => [r.name, r.requests])).toEqual([["host98", 1], ["host99", 1], ["", 3]]);
    // the next hour has room again
    vi.advanceTimersByTime(HOUR_MS);
    counter.begin({}, "host103");
    expect(takeRequests()[0].name).toBe("host103");
    vi.useRealTimers();
  });

  it("not kept, they go with the next ones", async () => {
    const counter = createCounter("in");
    counter.begin({}, "/x");
    db.do.mockRejectedValueOnce(new Error("gone"));
    await expect(keepRequests()).rejects.toThrow("gone");
    counter.begin({}, "/x");
    await keepRequests();
    const [sql, values] = db.do.mock.calls[1];
    expect(sql).toContain("ON DUPLICATE KEY UPDATE requests = requests + VALUES(requests)");
    expect(values.slice(1, 3)).toEqual(["in", "/x"]);
    expect(values[4]).toBe(2);
    // nothing since : nothing written
    await keepRequests();
    expect(db.do).toHaveBeenCalledTimes(2);
  });

  it("are read as numbers, the average of those timed", async () => {
    const hour = new Date("2026-12-27T10:00:00Z");
    db.do.mockResolvedValueOnce([{ hour, way: "in", requests: "5", failed: "1", ended: "4", ms: 100.4, highest_ms: 60.6 }]);
    expect((await describeRequestHours("2026-12-27T00:00:00Z")).hours).toEqual([{ at: hour.toISOString(), way: "in", requests: 5, failed: 1, ended: 4, ms: 100, highestMs: 61 }]);
    db.do.mockResolvedValueOnce([
      { hour, way: "in", name: "/x", requests: "5", failed: "0", ended: "4", ms: 100 },
      { hour, way: "out", name: "", requests: "1", failed: "1", ended: "0", ms: 0 },
    ]);
    const { from, names } = await describeRequestNames("2026-12-27T00:00:00Z", "2026-12-28T00:00:00Z");
    expect(from).toBe("2026-12-27T00:00:00Z");
    expect(names.map((n) => [n.at, n.averageMs])).toEqual([[hour.toISOString(), 25], [hour.toISOString(), null]]);
  });
});

describe("the observability switched off", () => {
  it("nothing is kept, nor made up for once on again ; the old hours still go", async () => {
    vi.useFakeTimers();
    const counter = createCounter("in");
    try {
      appConfig.showObservability = false;
      counter.begin({}, "/off");
      startUsageHistory();
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
      expect(db.do.mock.calls.map(([sql]) => sql.split(" ")[0])).toEqual(["DELETE", "DELETE"]);
      appConfig.showObservability = true;
      counter.begin({}, "/on");
      await vi.advanceTimersByTimeAsync(60 * 1000);
      expect(db.do.mock.calls.slice(2).map(([, values]) => values[2])).toEqual(["/on"]);
    } finally {
      appConfig.showObservability = true;
      vi.useRealTimers();
    }
  });
});

describe("the processor and the memory by the hour", () => {
  it("a minute is the average of its samples, none without one", () => {
    expect(averageOf([{ cpu: 10, memory: 40, appMemory: 1 }, { cpu: 30, memory: 50, appMemory: 3 }])).toEqual({ cpu: 20, memory: 45, appMemory: 2 });
    expect(averageOf([])).toBeNull();
  });

  it("a minute over 90 % is a busy one", async () => {
    for (const cpu of [89.9, 90]) await UsageHour.addMinute("n", { at: HOUR_MS * 5 + 1, cpu, memory: 1, appMemory: 1 });
    expect(db.do.mock.calls.map(([, values]) => values[9])).toEqual([0, 1]);
    expect(db.do.mock.calls[0][1][0]).toEqual(new Date(HOUR_MS * 5));
  });

  it("is read with the present of the nodes that still say", async () => {
    const row = (node, last_at) => ({
      hour: new Date("2026-12-27T10:00:00Z"),
      ...{ node, minutes: 2, busy_minutes: 1, cpu_sum: 50, memory_sum: 81, app_memory_sum: 3 },
      ...{ cpu_highest: 40.04, cpu_highest_at: new Date("2026-12-27T10:05:00Z"), memory_highest: 41, memory_highest_at: new Date("2026-12-27T10:06:00Z") },
      ...{ cpu_last: 10, memory_last: 40, last_at },
    });
    db.do.mockResolvedValueOnce([row("a", new Date()), row("b", new Date(Date.now() - HOUR_MS))]);
    const { hours } = await describeResourceHours();
    expect(hours[0]).toMatchObject({ node: "a", busyMinutes: 1, cpu: { average: 25, highest: 40, highestAt: "2026-12-27T10:05:00.000Z", now: 10 }, memory: { average: 40.5, now: 40 }, appMemory: 1.5 });
    expect(hours[1].cpu.now).toBeNull();
  });
});
