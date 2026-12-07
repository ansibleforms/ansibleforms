// /api/v2/registry : the registries of Connections > Registries (controllers/v2/registry.controller.js).
// The credentials' role options (showSettings or showConnectionsSettings), the credentials' admin
// rule (a user who is not an admin names no credential only an admin may, nor moves the address
// of a registry naming one), each write audited as a registry's, its Used by from the runtime
// environments, a delete refused while one names it, and Test connection on its v2 API.
import { describe, test, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, "..", p), "utf8");

// ------------------------------------------------------------------
// the model and the credentials' admin rule
// ------------------------------------------------------------------
const calls = [];
const stored = {
  1: { id: 1, name: "ghcr", url: "ghcr.io/myorg", credential: "ghcr-login", tls_verify: 1 },
  2: { id: 2, name: "quay", url: "quay.io/team", credential: null, tls_verify: 1 },
};
// the credentials only an admin may name (Credential.isAdminGuarded : a registry credential is one)
const guarded = new Set(["ghcr-login", "other-login"]);
let checkFails = null;

vi.mock("../src/models/registry.model.js", async () => {
  const Errors = (await import("../src/lib/errors.js")).default;
  return {
    default: {
      create: async (data) => { calls.push(["create", data]); return 3; },
      update: async (data, id) => { calls.push(["update", data, id]); return true; },
      delete: async (id) => {
        if (String(id) === "1") throw new Errors.ConflictError("Registry 'ghcr' is used by the execution environment 'rte-vmware': name another registry there first");
        calls.push(["delete", id]);
        return true;
      },
      findById: async (id) => (stored[id] ? { ...stored[id] } : null),
      findByName: async (name) => Object.values(stored).find((d) => d.name === name) || null,
      findAll: async () => Object.values(stored).map((d) => ({ ...d })),
      usageCounts: async () => new Map([["ghcr", 1]]),
      usedBy: async (name) => (name === "ghcr" ? [{ name: "rte-vmware", repository: "images", file: "rte-vmware/rte.yaml" }] : []),
      check: async (name) => {
        calls.push(["check", name]);
        if (checkFails) throw new Errors.BadRequestError(checkFails);
      },
    },
  };
});
vi.mock("../src/models/credential.model.v2.js", () => ({
  default: {
    firstAdminGuarded: async (names) => names.find((n) => guarded.has(n)) || null,
    exactPattern: (name) => `^${name}$`,
  },
}));
vi.mock("../src/auth/auth_entraid.js", () => ({ default: { initialize: async () => {} } }));
vi.mock("../src/auth/auth_oidc.js", () => ({ default: { initialize: async () => {} } }));

const { default: controller } = await import("../src/controllers/v2/registry.controller.js");

function call(handler, user, { body = {}, params = { id: "1" }, query = {} } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(data) { resolve({ status: this.statusCode, data }); return this; },
    };
    handler({ body, params, query, headers: {}, user: { user } }, res);
  });
}

const connections = { username: "ops", roles: ["ops"], options: { showConnectionsSettings: true } };
const admin = { username: "admin", roles: ["admin"], options: { showSettings: true } };

beforeEach(() => {
  calls.length = 0;
  checkFails = null;
});

// ------------------------------------------------------------------
// the routes
// ------------------------------------------------------------------
describe("the routes", () => {
  test("are mounted behind the credentials' role options", () => {
    expect(read("src/app.js")).toMatch(/app\.use\(`\/api\/v2\/registry`, cors\(\), authobj, Middleware\.checkConnectionsMiddleware, registryRoutesv2\)/);
  });

  test("list, read, create, update, delete and test", () => {
    const routes = read("src/routes/v2/registry.routes.js");
    for (const r of ["get('/'", "post('/'", "get('/:id'", "put('/:id'", "delete('/:id'", "post('/:id/check'"]) {
      expect(routes).toContain(`router.${r}`);
    }
  });

  test("are audited as a registry : its crud config names its table and its name, no secret", async () => {
    const { default: crud } = await import("../config/crud.config.js");
    expect(crud.registry.table).toBe("AnsibleForms.registries");
    expect(crud.registry.fields.find((f) => f.isNaturalKey)?.name).toBe("name");
    expect(crud.registry.fields.some((f) => f.isEncrypted)).toBe(false);
    expect(crud.registry.fields.find((f) => f.name === "tls_verify")?.isBoolean).toBe(true);
    expect(crud.repositories.fields.some((f) => f.name === "use_for_registries")).toBe(true);
  });
});

// ------------------------------------------------------------------
// list, read, write
// ------------------------------------------------------------------
describe("the registries", () => {
  test("the list counts the execution environments naming each", async () => {
    const { data } = await call(controller.find, connections);
    expect(data.records.map((r) => [r.name, r.used_by_count])).toEqual([["ghcr", 1], ["quay", 0]]);
  });

  test("one, with the execution environments naming it", async () => {
    const { data } = await call(controller.findById, connections);
    expect(data.used_by).toEqual([{ name: "rte-vmware", repository: "images", file: "rte-vmware/rte.yaml" }]);
    expect((await call(controller.findById, connections, { params: { id: "9" } })).status).toBe(404);
  });

  test("a create answers 201 with its id", async () => {
    const res = await call(controller.create, admin, { body: { name: "lab", url: "registry.lab:5000" } });
    expect(res.status).toBe(201);
    expect(res.data.id).toBe(3);
  });

  test("a delete while an execution environment names it is refused, saying which", async () => {
    const res = await call(controller.delete, admin);
    expect(res.status).toBe(409);
    expect(res.data.error).toMatch(/rte-vmware/);
    expect((await call(controller.delete, admin, { params: { id: "2" } })).status).toBe(200);
    expect(calls).toEqual([["delete", "2"]]);
  });
});

// ------------------------------------------------------------------
// the admin rule
// ------------------------------------------------------------------
describe("a user who is not an admin", () => {
  test("names no credential only an admin may ; a public registry needs none", async () => {
    expect((await call(controller.create, connections, { body: { name: "x", url: "r.example.com", credential: "ghcr-login" } })).status).toBe(403);
    expect((await call(controller.create, connections, { body: { name: "x", url: "r.example.com" } })).status).toBe(201);
  });

  test("moves no registry naming one elsewhere, but may describe it", async () => {
    expect((await call(controller.update, connections, { body: { url: "evil.example.com" } })).status).toBe(403);
    expect((await call(controller.update, connections, { body: { description: "ours", url: "ghcr.io/myorg", credential: "ghcr-login" } })).status).toBe(200);
    // a public registry : its address is theirs to change
    expect((await call(controller.update, connections, { params: { id: "2" }, body: { url: "quay.io/other" } })).status).toBe(200);
  });

  test("an admin's write is left as it is", async () => {
    expect((await call(controller.update, admin, { body: { url: "ghcr.io/other", credential: "other-login" } })).status).toBe(200);
  });
});

// ------------------------------------------------------------------
// Test connection
// ------------------------------------------------------------------
describe("Test connection", () => {
  test("asks the registry by its name, what failed said", async () => {
    expect((await call(controller.check, connections)).status).toBe(200);
    expect(calls).toEqual([["check", "ghcr"]]);
    checkFails = "Registry 'ghcr' (ghcr.io/myorg): the registry refused the login";
    const res = await call(controller.check, connections);
    expect(res.status).toBe(400);
    expect(res.data.error).toMatch(/refused the login/);
  });
});
