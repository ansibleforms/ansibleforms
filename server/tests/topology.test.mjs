// The controller nodes, the runners and the builders, and how each is connected (lib/topology.js)
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";

let nodes = [];
let runners = [];
let jobs = async () => [];
let check = async () => ({});
let asked = [];
// runner_checks, as its queries read and write it : shared by the nodes, as the database is
const table = new Map();
const old = (row, seconds) => Date.now() - row.asked_at >= seconds * 1000;
async function query(sql, vars) {
  if (/`jobs`/.test(sql)) return jobs();
  if (/^SELECT/.test(sql)) return [...table].map(([runner_id, r]) => ({ runner_id, ...r, stale: old(r, vars[0]) ? 1 : 0 }));
  if (/^INSERT IGNORE/.test(sql)) {
    if (table.has(vars[0])) return { affectedRows: 0 };
    table.set(vars[0], { check_key: vars[1], result: null, seen_at: null, asked_at: Date.now() });
    return { affectedRows: 1 };
  }
  if (/^DELETE/.test(sql)) { vars[0].forEach((id) => table.delete(id)); return {}; }
  if (/SET result=IF/.test(sql)) {
    const [key, , id, fresh, , seconds] = vars;
    const row = table.get(id);
    if (!row || !(fresh || row.check_key !== key || old(row, seconds))) return { affectedRows: 0 };
    table.set(id, { ...row, check_key: key, result: row.check_key === key ? row.result : null, asked_at: Date.now() });
    return { affectedRows: 1 };
  }
  const [result, id, key] = vars;
  if (table.get(id)?.check_key === key) Object.assign(table.get(id), { result, ...(/seen_at=NOW/.test(sql) ? { seen_at: Date.now() } : {}) });
  return {};
}
vi.mock("../src/models/db.model.js", () => ({ default: { do: (sql, vars) => query(sql, vars) } }));
vi.mock("../src/lib/nodes.js", () => ({ listNodes: async () => nodes }));
vi.mock("../src/runners/rteHub.js", () => ({ isSocketRunner: (r) => ["outbound", "inbound"].includes(r.rte_mode) }));
vi.mock("../src/models/runner.model.js", () => ({
  default: { findAll: async () => runners, check: async (r) => { asked.push(r.name); return check(r); } },
}));

let topology;
const settled = () => new Promise((r) => setImmediate(r));
const one = async (fresh) => (await topology.describeTopology(fresh)).runners[0];

beforeEach(async () => {
  vi.resetModules();
  vi.useRealTimers();
  nodes = [{ id: "af-one-8000", role: "all", version: "7.13.0", isWorker: true, self: true, alive: true }];
  runners = [];
  table.clear();
  jobs = async () => [];
  check = async () => ({});
  asked = [];
  topology = await import("../src/lib/topology.js");
});

describe("the topology", () => {
  test("those that need attention first : waiting for approval with what they said, then not connected", async () => {
    const socket = (id, name, more) => ({ id, name, type: "rte", rte_mode: "outbound", enabled: 1, ...more });
    runners = [socket(1, "a"), socket(2, "b", { enabled: 0 }), socket(3, "z-down"), socket(4, "c-down"), socket(5, "y-new", { pending: 1, pending_info: '{"host":"h1"}' })];
    check = async (r) => { if (r.name.endsWith("down")) throw new Error("not connected"); return {}; };
    const list = (await topology.describeTopology()).runners;
    assert.deepEqual(list.map((r) => r.name), ["y-new", "c-down", "z-down", "a", "b"]);
    assert.equal(list[0].pendingInfo, '{"host":"h1"}');
    assert.equal("pendingInfo" in list[1], false);
  });

  test("the controller nodes alive, no runner's node nor a dead one ; the one that answers always", async () => {
    nodes.push(
      { id: "worker-two-8000", role: "worker", version: "7.13.0", isWorker: false, self: false, alive: true },
      { id: "rte-x-8000", role: "rte", version: "7.13.0", alive: true },
      { id: "af-gone-8000", role: "all", version: "7.12.0", alive: false },
    );
    assert.deepEqual((await topology.describeTopology()).controllers.map((n) => n.id), ["af-one-8000", "worker-two-8000"]);
    nodes = [];
    const { controllers } = await topology.describeTopology();
    assert.equal(controllers.length, 1);
    assert.equal(controllers[0].self, true);
  });

  test("a socket runner : what its socket says, at once ; builders apart ; no secret given", async () => {
    runners = [
      { id: 2, name: "b", type: "builder", rte_mode: "outbound", enabled: 1, token: "t0ken" },
      { id: 1, name: "r", type: "rte", rte_mode: "outbound", enabled: 1, is_default: 1, description: "The DMZ", token: "t0ken", password: "p4ss" },
    ];
    check = async () => ({ socketNode: "af-one-8000", version: "7.12.0", olderRelease: true, capacity: { running: 1, maxJobs: 4 } });
    const t = await topology.describeTopology();
    assert.deepEqual(t.builders.map((b) => b.name), ["b"]);
    assert.deepEqual(t.runners, [{
      id: 1, name: "r", description: "The DMZ", uri: null, kind: "rte", isDefault: true, mode: "outbound", state: "connected", connection: "connected", reason: null,
      node: "af-one-8000", version: "7.12.0", older: true, running: 1, maxJobs: 4, lastSeen: null, enabled: true, managed: false,
    }]);
    assert.doesNotMatch(JSON.stringify(t), /t0ken|p4ss/);
    check = async () => { throw new Error("not connected"); };
    const down = await one();
    assert.deepEqual([down.state, down.reason], ["down", "not connected"]);
  });

  test("one waiting for approval is not asked ; one turned off says so, and whether it answers", async () => {
    runners = [
      { id: 1, name: "a", type: "rte", rte_mode: "outbound", enabled: 1, pending: 1 },
      { id: 2, name: "b", type: "awx", enabled: 0, pending: 0 },
      { id: 3, name: "c-down", type: "awx", enabled: 0, pending: 0 },
    ];
    check = async (r) => { if (r.name === "c-down") throw new Error("unreachable"); return {}; };
    const list = (await topology.describeTopology(true)).runners;
    assert.deepEqual(list.map((r) => [r.state, r.connection, r.reason]), [["pending", null, null], ["off", "connected", null], ["off", "down", "unreachable"]]);
    assert.deepEqual(asked.sort(), ["b", "c-down"]);
  });

  test("one without a socket : checking until it answers, then asked once a minute ; its jobs counted", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    runners = [{ id: 1, name: "awx", type: "awx", flavour: "aap", uri: "https://a", enabled: 1 }];
    jobs = async () => [{ runner: "awx", running: 3 }];
    check = async () => ({ version: "4.5" });
    assert.equal((await one()).state, "checking");
    await settled();
    const row = await one();
    assert.deepEqual([row.kind, row.state, row.version, row.running], ["aap", "connected", "4.5", 3]);
    const answered = row.lastSeen;
    assert.equal(answered, Date.now());
    assert.equal(asked.length, 1);
    // a minute later : asked again, what it said before shown meanwhile
    vi.advanceTimersByTime(topology.CHECK_MS);
    check = async () => { throw new Error("down now"); };
    assert.equal((await one()).state, "connected");
    await settled();
    assert.equal((await one()).state, "down");
    assert.equal(asked.length, 2);
    // down : when it last answered, a minute ago
    assert.equal((await one()).lastSeen, answered);
    // Refresh : asked and waited for
    check = async () => ({ version: "4.6" });
    assert.equal((await one(true)).version, "4.6");
    // Test connection : that one only
    assert.equal((await one(999)).version, "4.6");
    assert.equal(asked.length, 3);
    check = async () => ({ version: "4.7" });
    assert.equal((await one(runners[0].id)).version, "4.7");
    // another address : what the one before answered says nothing of it
    runners = [{ ...runners[0], uri: "https://b" }];
    assert.equal((await one()).state, "checking");
    // deleted : its answer too
    runners = [];
    await topology.describeTopology();
    assert.equal(table.size, 0);
  });

  test("several nodes : one asks, and every one says what it was answered", async () => {
    runners = [{ id: 1, name: "awx", type: "awx", uri: "https://a", enabled: 1, token: "t0ken" }];
    check = async () => ({ version: "4.5", details: "more" });
    await Promise.all([one(), one(), one()]);
    await settled();
    assert.equal(asked.length, 1);
    vi.resetModules();
    const other = await import("../src/lib/topology.js");
    assert.equal((await other.describeTopology()).runners[0].version, "4.5");
    assert.equal(asked.length, 1);
    assert.doesNotMatch(JSON.stringify([...table]), /t0ken|more/);
  });

  test("one that never answers is down after a while, and the jobs not counted break nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    runners = [{ id: 1, name: "awx", type: "awx", uri: "https://a", enabled: 1 }];
    jobs = async () => { throw new Error("no jobs table"); };
    check = () => new Promise(() => {});
    assert.equal((await one()).state, "checking");
    await vi.advanceTimersByTimeAsync(topology.ANSWER_MS);
    const row = await one();
    assert.equal(row.state, "down");
    assert.match(row.reason, /No answer within 10 seconds/);
  });
});
