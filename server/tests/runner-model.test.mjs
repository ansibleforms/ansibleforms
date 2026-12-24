// Runners (server/src/models/runner.model.js) : what each type needs, one default per type,
// and secrets the api showed masked are never stored as the mask.
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST = process.env.DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.DB_PORT || "3306";
process.env.DB_USER = process.env.DB_USER || "test";
process.env.DB_PASSWORD = process.env.DB_PASSWORD || "test";

let rows;
let writes;
vi.mock("../src/models/crud.model.js", () => ({
  default: class {
    static getCache() { return null; }
    static changed() {}
    static assertRequired() {}
    static async checkExist() {}
    static async assertNotManaged() {}
    static async findAll() { return rows; }
    static async findById(modelName, id) { return rows.find((r) => r.id == id); }
    static async findByName(modelName, name) { return rows.find((r) => r.name === name); }
    static async create(modelName, data) { writes.push({ op: "create", data }); const id = rows.length + 1; rows.push({ id, ...data }); return id; }
    static async update(modelName, data, id) { writes.push({ op: "update", data, id }); Object.assign(rows.find((r) => r.id == id), data); return true; }
    static async delete() { return true; }
  },
}));
const cleared = [];
const deletes = [];
// what a rename wrote : the jobs and the leases of the runner
const moved = [];
let aliveNodes = new Set();
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      if (/SET is_default = 0/.test(sql)) {
        cleared.push({ sql, params });
        for (const r of rows) if (r.id != params[0] && r.type === params[1]) r.is_default = 0;
        return { changedRows: 1 };
      }
      if (/AnsibleForms.`(jobs|runner_leases)`/.test(sql)) {
        moved.push({ sql, params });
        return { affectedRows: 1 };
      }
      if (/SELECT credential_type FROM AnsibleForms.`credentials`/.test(sql)) return rows.filter((r) => r.name === params[0] && r.credential_type);
      if (/FROM AnsibleForms.`nodes` WHERE id IN/.test(sql)) return params[0].filter((id) => aliveNodes.has(id)).map((id) => ({ id }));
      if (/^DELETE FROM AnsibleForms.`runners`/.test(sql)) {
        deletes.push({ sql, params });
        return { affectedRows: 2 };
      }
      return [];
    },
  },
}));

const { default: Runner, SECRET_MASK } = await import("../src/models/runner.model.js");

beforeEach(() => {
  rows = [
    { id: 1, name: "rte-1", type: "rte", uri: "http://rte:8000", token: "t", is_default: 1 },
    { id: 2, name: "aap", type: "awx", uri: "https://aap", token: "a", is_default: 1 },
  ];
  writes = [];
  cleared.length = 0;
  deletes.length = 0;
  moved.length = 0;
  aliveNodes = new Set();
});

describe("what each type needs", () => {
  test("an rte needs its token", async () => {
    await assert.rejects(Runner.create({ name: "x", type: "rte", uri: "http://x" }), /needs a token/);
    await Runner.create({ name: "x", type: "rte", uri: "http://x//", token: "t" });
    assert.equal(rows.at(-1).uri, "http://x", "trailing slashes go");
  });

  test("an awx needs a token, or a username and password with use credentials", async () => {
    await assert.rejects(Runner.create({ name: "y", type: "awx", uri: "https://y" }), /needs a token, or use credentials/);
    await assert.rejects(Runner.create({ name: "y", type: "awx", uri: "https://y", use_credentials: 1, username: "u" }), /username and a password/);
    await Runner.create({ name: "y", type: "awx", uri: "https://y", use_credentials: 1, username: "u", password: "p" });
  });

  test("a semaphore needs a token and a project, and signs in with the token only", async () => {
    await assert.rejects(Runner.create({ name: "s", type: "semaphore", uri: "https://s", project: "1" }), /needs an API token/);
    await assert.rejects(Runner.create({ name: "s", type: "semaphore", uri: "https://s", token: "t" }), /needs a project \(the project id\)/);
    await assert.rejects(Runner.create({ name: "s", type: "semaphore", uri: "https://s", token: "t", project: "  " }), /needs a project/);
    await Runner.create({ name: "s", type: "semaphore", uri: "https://s/", token: "t", project: " 1 ", use_credentials: 1 });
    assert.equal(rows.at(-1).project, "1");
    assert.equal(rows.at(-1).use_credentials, 0);
  });

  test("the first semaphore, rundeck or jenkins runner is its type's default, as an rte or an awx", async () => {
    await Runner.create({ name: "s1", type: "semaphore", uri: "https://s", token: "t", project: "1" });
    assert.equal(rows.at(-1).is_default, 1, "the first of its type");
    await Runner.create({ name: "s2", type: "semaphore", uri: "https://s2", token: "t", project: "1" });
    assert.equal(rows.at(-1).is_default || 0, 0, "the second is not");
    await Runner.create({ name: "r1", type: "rundeck", uri: "https://r", token: "t", project: "af" });
    assert.equal(rows.at(-1).is_default, 1, "a type of its own");
    const s2 = rows.find((r) => r.name === "s2").id;
    await Runner.update({ is_default: 1 }, s2);
    assert.equal(rows.find((r) => r.id === s2).is_default, 1);
    assert.equal(rows.find((r) => r.name === "s1").is_default, 0, "one default per type");
  });

  test("a rundeck needs a token and a project name", async () => {
    await assert.rejects(Runner.create({ name: "r", type: "rundeck", uri: "https://r", project: "af" }), /needs an API token/);
    await assert.rejects(Runner.create({ name: "r", type: "rundeck", uri: "https://r", token: "t" }), /needs a project \(the project name\)/);
    await Runner.create({ name: "r", type: "rundeck", uri: "https://r", token: "t", project: "af" });
    assert.equal(rows.at(-1).project, "af");
  });

  test("a jenkins needs a user and its API token ; its folder is optional", async () => {
    await assert.rejects(Runner.create({ name: "j", type: "jenkins", uri: "https://j", token: "t" }), /needs a username/);
    await assert.rejects(Runner.create({ name: "j", type: "jenkins", uri: "https://j", username: "af" }), /needs an API token/);
    await Runner.create({ name: "j", type: "jenkins", uri: "https://j", username: "af", token: "t", is_default: 1 });
    assert.equal(rows.at(-1).project ?? null, null);
    assert.equal(rows.at(-1).is_default, 1);
    assert.equal(rows.at(-1).use_credentials, 0);
  });

  test("an unknown type is refused", async () => {
    await assert.rejects(Runner.create({ name: "z", type: "local", uri: "x" }), /Unknown runner type 'local'/);
  });

  test("an update is checked on the row as it will be stored", async () => {
    await Runner.update({ description: "only this changes" }, 1);
    await assert.rejects(Runner.update({ use_credentials: 1 }, 2), /username and a password/);
  });

  test("its type stays what it was made as ; an AWX one may change flavour ; the seed may change it", async () => {
    await assert.rejects(Runner.update({ type: "awx" }, 1), /keeps the type it was made as: 'rte-1' is rte/);
    await Runner.update({ type: "awx", flavour: "ascender" }, 2);
    assert.equal(rows[1].flavour, "ascender");
    await Runner.update({ type: "awx", uri: "https://awx", token: "t" }, 1, { fromSeed: true });
    assert.equal(rows[0].type, "awx");
  });
});

describe("the product of an awx runner (flavour)", () => {
  test("aap and ascender are kept, an empty one means AWX", async () => {
    await Runner.create({ name: "f1", type: "awx", uri: "https://aap.example.com/api/controller/v2", token: "t", flavour: "aap" });
    assert.equal(rows.at(-1).flavour, "aap");
    await Runner.create({ name: "f2", type: "awx", uri: "https://awx.example.com/api/v2", token: "t", flavour: "" });
    assert.equal(rows.at(-1).flavour, null);
  });

  test("an unknown flavour is refused", async () => {
    await assert.rejects(Runner.create({ name: "f3", type: "awx", uri: "https://x", token: "t", flavour: "tower" }), /Unknown runner flavour 'tower'/);
  });
});

describe("one default per type", () => {
  test("a new default rte clears only the other rte, the awx default stays", async () => {
    await Runner.create({ name: "rte-2", type: "rte", uri: "http://rte2", token: "t", is_default: 1 });
    assert.equal(rows.find((r) => r.name === "rte-1").is_default, 0);
    assert.equal(rows.find((r) => r.name === "aap").is_default, 1);
    assert.deepEqual(cleared[0].params.slice(1), ["rte"]);
  });

  test("findDefault looks only at its own type", async () => {
    assert.equal((await Runner.findDefault("rte")).name, "rte-1");
    assert.equal((await Runner.findDefault("awx")).name, "aap");
    rows = rows.filter((r) => r.type !== "awx");
    assert.equal(await Runner.findDefault("awx"), null);
  });
});

describe("the first runner of a type is its default", () => {
  test("added without the tick, it becomes the default when its type has none", async () => {
    rows = rows.filter((r) => r.type !== "rte");
    await Runner.create({ name: "rte-new", type: "rte", uri: "http://n", token: "t" });
    assert.equal(rows.find((r) => r.name === "rte-new").is_default, 1);
  });

  test("not when its type already has a default", async () => {
    await Runner.create({ name: "rte-2", type: "rte", uri: "http://n", token: "t" });
    assert.ok(!rows.find((r) => r.name === "rte-2").is_default);
    assert.equal(rows.find((r) => r.name === "rte-1").is_default, 1);
  });

  test("not for the seed, which declares the flag itself", async () => {
    rows = rows.filter((r) => r.type !== "rte");
    await Runner.create({ name: "rte-seed", type: "rte", uri: "http://n", token: "t" }, { fromSeed: true });
    assert.ok(!rows.find((r) => r.name === "rte-seed").is_default);
  });
});

describe("masked secrets", () => {
  test("the mask sent back means unchanged, for the token and the password", async () => {
    rows[1].use_credentials = 1;
    rows[1].username = "u";
    rows[1].password = "real";
    await Runner.update({ token: SECRET_MASK, password: SECRET_MASK, description: "x" }, 2);
    const write = writes.at(-1).data;
    assert.equal("token" in write, false);
    assert.equal("password" in write, false);
    assert.equal(rows[1].password, "real");
  });
});

describe("runners an RTE registered itself", () => {
  test("the api cannot set or change which RTE registered a runner", async () => {
    await Runner.create({ name: "x", type: "rte", uri: "http://x", token: "t", node_id: "rte-x-8000", pending: 1 });
    assert.equal(rows.at(-1).node_id, undefined);
    assert.equal(rows.at(-1).pending, undefined, "nor that it waits for approval");
    await Runner.update({ node_id: "rte-y-8000" }, 1);
    assert.equal(rows[0].node_id, undefined);
  });

  test("the RTE itself can", async () => {
    await Runner.create({ name: "x", type: "rte", uri: "http://x", token: "t", node_id: "rte-x-8000" }, { fromRte: true });
    assert.equal(rows.at(-1).node_id, "rte-x-8000");
  });

  test("the sweep removes only registered, unmanaged runners whose RTE is long gone", async () => {
    assert.equal(await Runner.removeUnresponsive(), 2);
    const { sql, params } = deletes[0];
    assert.match(sql, /node_id IS NOT NULL/);
    assert.match(sql, /COALESCE\(managed, 0\) = 0/);
    assert.match(sql, /node_id IN \(SELECT id FROM AnsibleForms.`nodes` WHERE last_seen </);
    // no alias to resolve : the connection has no default database
    assert.doesNotMatch(sql, /DELETE \w+ FROM/);
    assert.deepEqual(params, [600]);
  });
});

describe("a runner's address from its credential", () => {
  const login = (over) => ({ id: 50, name: "jenkins-login", credential_type: "jenkins", url: "https://jenkins.example.com", ignore_certs: 1, ca_bundle: "CA", ...over });

  test("a credential with an address: no uri of its own is needed, and one sent is emptied", async () => {
    rows.push(login());
    await Runner.create({ name: "j", type: "jenkins", credential: "jenkins-login" });
    assert.equal(rows.at(-1).uri, "");
    await Runner.create({ name: "k", type: "jenkins", uri: "http://old", ignore_certs: 1, credential: "jenkins-login" });
    assert.equal(rows.at(-1).uri, "");
    assert.equal(rows.at(-1).ignore_certs, 0);
  });

  test("a credential without one: its own uri is needed", async () => {
    rows.push(login({ url: null }));
    await assert.rejects(Runner.create({ name: "j", type: "jenkins", credential: "jenkins-login" }), /needs an address/);
    await Runner.create({ name: "j", type: "jenkins", uri: "http://own", credential: "jenkins-login" });
    assert.equal(rows.at(-1).uri, "http://own");
  });

  test("an rte takes its credential's address too ; one that registered itself keeps its own", async () => {
    rows.push(login({ name: "rte-token", credential_type: "rte" }));
    await Runner.create({ name: "r", type: "rte", credential: "rte-token" });
    assert.equal(rows.at(-1).uri, "");
    assert.equal(await Runner.connectionFor({ type: "rte", credential: "rte-token", node_id: "n1" }), null);
  });

  test("the address and TLS a runner connects with are its credential's", async () => {
    rows.push(login());
    const conn = await Runner.connectionFor({ type: "jenkins", credential: "jenkins-login" });
    assert.deepEqual(conn, { uri: "https://jenkins.example.com", ignore_certs: 1, ca_bundle: "CA" });
  });
});

describe("a runner's credential is of its kind", () => {
  test("a jenkins needs a jenkins one, an awx runner an awx, aap or ascender one", async () => {
    rows.push({ id: 60, name: "j", credential_type: "jenkins", url: "http://j" }, { id: 61, name: "a", credential_type: "aap", url: "https://a/api/controller/v2" }, { id: 62, name: "p", credential_type: "userpass" });
    await Runner.create({ name: "jk", type: "jenkins", credential: "j" });
    await assert.rejects(Runner.create({ name: "jk2", type: "jenkins", credential: "a" }), /A jenkins runner signs in with a jenkins credential: 'a' is aap/);
    await Runner.create({ name: "aap", type: "awx", flavour: "aap", credential: "a" });
    await assert.rejects(Runner.create({ name: "jk3", type: "jenkins", uri: "http://own", credential: "p" }), /is userpass/);
  });

  test("the config seed may still name an api or userpass one (deprecated)", async () => {
    rows.push({ id: 63, name: "p", credential_type: "userpass" });
    await Runner.create({ name: "jk", type: "jenkins", uri: "http://own", credential: "p" }, { fromSeed: true });
    assert.equal(rows.at(-1).credential, "p");
  });
});

describe("the RTE's pin on a runner (rte_cert_sha256)", () => {
  beforeEach(() => {
    rows.push({ id: 3, name: "rte-in", type: "rte", uri: "https://rte", token: "t", ca_bundle: "PEM-A", rte_cert_sha256: "abc" });
  });

  test("never written through the API", async () => {
    await Runner.update({ rte_cert_sha256: "forged" }, 3);
    assert.equal(rows.find((r) => r.id === 3).rte_cert_sha256, "abc");
  });

  test("a ca_bundle changed through the API clears it ; the same one sent back keeps it", async () => {
    await Runner.update({ ca_bundle: "PEM-A" }, 3);
    assert.equal(rows.find((r) => r.id === 3).rte_cert_sha256, "abc");
    await Runner.update({ ca_bundle: "PEM-B" }, 3);
    assert.equal(rows.find((r) => r.id === 3).rte_cert_sha256, null);
  });

  test("the RTE hub writes it", async () => {
    await Runner.update({ ca_bundle: "PEM-C", rte_cert_sha256: "def" }, 3, { fromRte: true });
    assert.equal(rows.find((r) => r.id === 3).rte_cert_sha256, "def");
  });
});

describe("a runner renamed", () => {
  const jobsMoved = () => moved.filter((m) => m.sql.startsWith("UPDATE AnsibleForms.`jobs`")).map((m) => m.params);

  test("its jobs and its socket's lease follow the new name", async () => {
    await Runner.update({ name: "rte-new" }, 1);
    assert.deepEqual(jobsMoved(), [["rte-new", "rte-1"]]);
    const leases = moved.filter((m) => m.sql.includes("`runner_leases`"));
    assert.deepEqual(leases.map((m) => m.sql.split(" ")[0]), ["DELETE", "UPDATE"], "a lease left of the new name goes first");
    assert.deepEqual(leases.map((m) => m.params), [["rte-new", "rte-1"], ["rte-new", "rte-1"]]);
  });

  test("saved with the same name, or without one : nothing moves", async () => {
    await Runner.update({ name: "rte-1", description: "x" }, 1);
    await Runner.update({ description: "y" }, 1);
    assert.equal(moved.length, 0);
  });

  test("taken over by the config seed under another name : its jobs move once", async () => {
    rows.push({ id: 3, name: "self", type: "rte", uri: "http://self:8000", token: "t", node_id: "n1" });
    await Runner.adoptRegistered({ name: "seeded", type: "rte", uri: "http://self:8000", token: "t" }, rows.at(-1), { fromSeed: true });
    assert.deepEqual(jobsMoved(), [["seeded", "self"]]);
  });
});
