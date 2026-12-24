// manageBuilders (#1795) : a user whose role has it adds, changes, approves, rejects and deletes
// the builders without the admin role, and makes the token credential a new one signs in with. The
// other runners stay an admin's, and nothing they may set on a builder reaches a runner's secrets.
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const calls = [];
const rows = {
  1: { id: 1, name: "rte", type: "rte", credential: "rte-token", rte_mode: "outbound", enabled: 1 },
  2: { id: 2, name: "builder", type: "builder", credential: "builder-token", rte_mode: "outbound", enabled: 1, is_default: 0, pending: 0 },
};
vi.mock("../src/models/runner.model.js", () => ({
  SECRET_MASK: "********",
  default: {
    create: async (data) => { calls.push(["create", data]); return 3; },
    update: async (data, id) => { calls.push(["update", data, id]); return true; },
    delete: async (id) => { calls.push(["delete", id]); return true; },
    approve: async (id) => { calls.push(["approve", id]); return rows[id]; },
    reject: async (id) => { calls.push(["reject", id]); return rows[id]; },
    findById: async (id) => rows[id],
    findStoredById: async (id) => { if (!rows[id]) throw new Error("not found"); return rows[id]; },
    signedInBy: async (credential, exceptId) => Object.values(rows).filter((r) => r.credential === String(credential) && r.id !== Number(exceptId)),
    findAll: async () => [],
  },
}));
vi.mock("../src/models/runnerJoinToken.model.js", () => ({ default: { create: async () => { calls.push(["jointoken"]); return { id: 1 }; } } }));

const { default: controller } = await import("../src/controllers/v2/runner.controller.js");
const { mayMakeBuilderCredential } = await import("../src/lib/builderRights.js");

function call(handler, user, { body, id } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(data) { resolve({ status: this.statusCode, data }); return this; },
    };
    handler({ body, params: id === undefined ? {} : { id: String(id) }, headers: {}, user: { user } }, res);
  });
}

const manager = { username: "ops", roles: ["ops"], options: { showConnectionsSettings: true, manageBuilders: true } };
const other = { username: "jane", roles: ["ops"], options: { showSettings: true, manageBuilders: false } };
const admin = { username: "admin", roles: ["admin"], options: {} };
// what the New builder dialog sends (config/settings.js builders)
const made = { name: "b2", description: "", credential: "builder-token", type: "builder", rte_mode: "outbound", enabled: 1 };

beforeEach(() => { calls.length = 0; });

describe("a user with manageBuilders", () => {
  test("adds a builder, as the dialog sends it", async () => {
    expect((await call(controller.create, manager, { body: made })).status).toBe(201);
  });

  test("changes, turns off, approves, rejects and deletes one", async () => {
    expect((await call(controller.update, manager, { id: 2, body: { name: "b", description: "d", credential: "builder-token", rte_max_jobs: null, enabled: 1 } })).status).toBe(200);
    expect((await call(controller.update, manager, { id: 2, body: { enabled: 0 } })).status).toBe(200);
    expect((await call(controller.approve, manager, { id: 2 })).status).toBe(200);
    expect((await call(controller.reject, manager, { id: 2 })).status).toBe(200);
    expect((await call(controller.delete, manager, { id: 2 })).status).toBe(200);
    expect(calls.map((c) => c[0])).toEqual(["update", "update", "approve", "reject", "delete"]);
  });

  test("sends a whole row back as it was read", async () => {
    expect((await call(controller.update, manager, { id: 2, body: { ...rows[2], token: "********", description: "new" } })).status).toBe(200);
  });

  test.each(["update", "delete", "approve", "reject"])("%s: not another runner, whatever the body says it is", async (fn) => {
    expect((await call(controller[fn], manager, { id: 1, body: { type: "builder", enabled: 0 } })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("adds no other runner", async () => {
    for (const type of ["rte", "awx", undefined, ["builder"], "Builder"]) {
      expect((await call(controller.create, manager, { body: { ...made, type } })).status).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  test.each([
    ["dialed by the controller", { rte_mode: "inbound" }],
    ["at an address", { uri: "http://evil" }],
    ["with a token of its own", { token: "mine-is-long-enough" }],
    ["as a default", { is_default: 1 }],
    ["as a runner", { type: "rte" }],
    ["with a column in another case", { URI: "http://evil" }],
    ["with a field emptied", { rte_mode: "" }],
  ])("sets no builder %s", async (_n, extra) => {
    expect((await call(controller.update, manager, { id: 2, body: extra })).status).toBe(403);
    expect((await call(controller.create, manager, { body: { ...made, ...extra } })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("has no builder sign in with a runner's credential, however it is named", async () => {
    for (const credential of ["rte-token", ["rte-token"], { name: "rte-token" }]) {
      expect((await call(controller.create, manager, { body: { ...made, credential } })).status).toBe(403);
      expect((await call(controller.update, manager, { id: 2, body: { credential } })).status).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  test("makes no join token : any kind of runner adds itself with one", async () => {
    expect((await call(controller.createJoinToken, manager, { body: { name: "x" } })).status).toBe(403);
  });

  test("gets the same answer for a runner that is not there", async () => {
    expect((await call(controller.delete, manager, { id: 99 })).status).toBe(403);
  });
});

describe("the others", () => {
  test("without manageBuilders : no builder, and the answer says what is missing", async () => {
    const r = await call(controller.update, other, { id: 2, body: { enabled: 0 } });
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.data)).toContain("Manage builders");
    expect((await call(controller.create, other, { body: made })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("an admin : everything, whatever their options", async () => {
    expect((await call(controller.create, admin, { body: { ...made, credential: "rte-token" } })).status).toBe(201);
    expect((await call(controller.update, admin, { id: 1, body: { uri: "http://new" } })).status).toBe(200);
  });
});

describe("the credential of a new builder", () => {
  const ask = (user, body) => mayMakeBuilderCredential({ body, user: { user } });
  const token = { name: "b2-token", description: "", credential_type: "rte", password: "a-long-enough-token", url: "", secret_store: "", secret_ref: "", ignore_certs: 0, ca_bundle: null };

  test("a token, as the dialog sends it", () => {
    expect(ask(manager, token)).toBe(true);
    expect(ask(other, token)).toBe(false);
  });

  test("nothing that has an address, reads a secret store or is of another type", () => {
    for (const extra of [{ url: "http://evil" }, { secret_store: "vault" }, { secret_ref: "a/b" }, { vault_path: "a" }, { secret_write: true }, { credential_type: "awx" }, { name: ["x"] }]) {
      expect(ask(manager, { ...token, ...extra })).toBe(false);
    }
  });
});
