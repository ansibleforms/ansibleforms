// The HTTP requests the server gets and makes (lib/requestCounts.js), counted from Node's own channels
import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import http from "node:http";
import axios from "axios";
import { createCounter, pathOf, describeNetwork, startRequestCounts, SLOT_MS, HISTORY_MS } from "../src/lib/requestCounts.js";

afterEach(() => vi.useRealTimers());

describe("a counter", () => {
  it("has the last minute's requests at each slot, and forgets those over an hour old", () => {
    vi.useFakeTimers({ now: SLOT_MS * 1000 });
    const counter = createCounter();
    for (let i = 0; i < 3; i++) counter.begin({}, "a");
    vi.advanceTimersByTime(SLOT_MS);
    counter.begin({}, "b");
    vi.advanceTimersByTime(SLOT_MS);
    expect(counter.describe().history.map((h) => h.perMinute)).toEqual([3, 4]);
    expect(counter.describe()).toMatchObject({ perMinute: 4, requests: 4, underWay: 4, averageMs: null, top: { name: "a", requests: 3 } });
    vi.advanceTimersByTime(60 * 1000);
    expect(counter.describe().perMinute).toBe(0);
    vi.advanceTimersByTime(HISTORY_MS);
    expect(counter.describe()).toMatchObject({ requests: 0, top: null });
    expect(counter.describe().history).toHaveLength(HISTORY_MS / SLOT_MS);
  });

  it("ends a request once, one held open not timed", () => {
    const counter = createCounter();
    const [a, b] = [{}, {}];
    counter.begin(a);
    counter.begin(b);
    counter.end(a, { failed: true });
    counter.end(a, { failed: true });
    counter.end(b, { timed: false });
    expect(counter.describe()).toMatchObject({ requests: 2, failed: 1, underWay: 0 });
    // (the time of the first alone)
    expect(counter.describe().averageMs).toBeLessThan(1000);
  });
});

describe("a path", () => {
  it("is counted without its query, its ids and its keys", () => {
    expect(pathOf("/api/v2/job/12?token=x")).toBe("/api/v2/job/:id");
    expect(pathOf("/x/3f2504e0-4f89-11d3-9a0c-0305e82c3301/y")).toBe("/x/:id/y");
    expect(pathOf("/")).toBe("/");
  });
});

describe("the requests of the process", () => {
  let server;
  let url;
  beforeAll(async () => {
    startRequestCounts();
    server = http.createServer((req, res) => {
      res.statusCode = Number(req.url.slice(1)) || 200;
      res.end("x");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => server.close());

  it("both ways, by axios and by fetch : a 404 fails for who asked, a 500 for both", async () => {
    for (const status of [200, 404, 500]) await axios.get(`${url}/${status}`, { validateStatus: () => true });
    await (await fetch(`${url}/200`)).text();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const { incoming, outgoing } = describeNetwork();
    expect(incoming).toMatchObject({ requests: 4, failed: 1, underWay: 0, top: { name: "/:id", requests: 4 } });
    expect(outgoing).toMatchObject({ requests: 4, failed: 2, underWay: 0, top: { name: url.slice(7), requests: 4 } });
    expect(outgoing.averageMs).not.toBeNull();
  });

  it("one nobody answers has failed", async () => {
    const before = describeNetwork().outgoing.failed;
    await expect(axios.get("http://127.0.0.1:1/")).rejects.toThrow();
    expect(describeNetwork().outgoing.failed).toBe(before + 1);
  });
});
