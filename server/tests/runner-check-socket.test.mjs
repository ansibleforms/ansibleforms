// Test connection of a runner with a socket (runners/rte.js) : connected only once its RTE answered
import { test, describe, vi } from "vitest";
import assert from "node:assert/strict";

for (const key of ["DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "ENCRYPTION_SECRET", "ACCESS_TOKEN_SECRET"]) process.env[key] ||= "test";

let state = null;
vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));
vi.mock("../src/runners/rteHub.js", () => ({ socketState: async () => state, isSocketRunner: () => true }));

const { default: rte } = await import("../src/runners/rte.js");
const { SOCKET_CONTRACT } = await import("../src/rte/socket/protocol.js");
const runner = { name: "dmz", type: "rte", rte_mode: "inbound", uri: "http://dmz:8000" };

describe("the connection test of a socket runner", () => {
  test("connected : its RTE said who it is", async () => {
    state = { alive: true, node_id: "af-one-8000", rte_id: "rte-dmz-8000", info: { version: "7.13.0", contract: SOCKET_CONTRACT } };
    assert.equal((await rte.check(runner)).socketNode, "af-one-8000");
  });

  test("connected, and it cannot use its engine : the reason, not OK", async () => {
    state = { alive: true, node_id: "af-one-8000", rte_id: "rte-dmz-8000", info: { version: "7.14.0", contract: SOCKET_CONTRACT, engineError: "permission denied" } };
    await assert.rejects(rte.check(runner), (e) => e.connected === true && /'dmz' is connected but cannot use its engine, so no job can run: permission denied/.test(e.message));
  });

  test("a node still dialing it holds its lease, and nothing answered : not connected", async () => {
    state = { alive: true, node_id: "af-one-8000", rte_id: null, info: null };
    await assert.rejects(rte.check(runner), /'dmz' \(inbound\) is not connected: no controller node could dial it/);
  });

  test("no node holds it", async () => {
    state = null;
    await assert.rejects(rte.check(runner), /the runner 'dmz' .* is not connected/);
    await assert.rejects(rte.check({ ...runner, type: "builder", rte_mode: "outbound" }), /the builder 'dmz' .* from the builder to the controller/);
  });
});
