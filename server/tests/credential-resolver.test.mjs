// One credential resolver for every consumer: database queries, playbook and AWX jobs and
// the REST expression helpers. Before 7.x there were three copies with different rules,
// and fnCredentials silently ignored the fallback the docs promise.
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// rows by exact name ; the resolver's SQL is WHERE name REGEXP ?, emulated with RegExp
let rows = [];
let lookups = 0;
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, vars) => {
      if (/WHERE name REGEXP \?/.test(sql)) {
        lookups++;
        const re = new RegExp(Array.isArray(vars) ? vars[0] : vars);
        return rows.filter((r) => re.test(r.name)).map((r) => ({ ...r }));
      }
      if (/^DELETE/i.test(sql)) {
        const id = Array.isArray(vars) ? vars[0] : vars;
        const before = rows.length;
        rows = rows.filter((r) => r.id !== id);
        return { affectedRows: before - rows.length };
      }
      if (/WHERE \?\? = \?/.test(sql)) { // CrudModel.checkExist : [table, key, id]
        return rows.filter((r) => r.id == vars[2]).map(() => ({ 1: 1 }));
      }
      if (/WHERE `?id`?\s*=\s*\?/i.test(sql)) {
        const id = Array.isArray(vars) ? vars[0] : vars;
        return rows.filter((r) => r.id == id).map((r) => ({ managed: 0, ...r }));
      }
      if (/WHERE name\s*=\s*\?|WHERE `?name`?\s*=\s*\?/i.test(sql)) {
        // the resolver's exact-name lookup counts as a lookup too
        if (/^SELECT host,port/.test(sql)) lookups++;
        const name = Array.isArray(vars) ? vars[0] : vars;
        return rows.filter((r) => r.name === name).map((r) => ({ ...r }));
      }
      return [];
    },
  },
}));

// the store registry : the store's own cache is its business, so every read reaches here
const vault = { payload: {}, reads: 0, last: null };
vi.mock("../src/secrets/providers/index.js", () => ({
  VAULT_STORE_NAME: "vault",
  readSecret: async (store, ref) => { vault.reads++; vault.last = { store, ref }; return vault.payload; },
  mapPayloadToCredential: (p) => ({ ...p, user: p.user ?? p.username ?? "", password: p.password ?? "", ...(p.address ? { host: p.address } : {}) }),
  parseInlineSecret: (n) => {
    if (typeof n !== "string") return null;
    if (n.startsWith("vault:")) return { store: "vault", ref: n.slice(6) };
    if (n.startsWith("secret:")) { const [store, ...ref] = n.slice(7).split(":"); return { store, ref: ref.join(":") }; }
    return null;
  },
}));

const appConfig = (await import("./__mocks__/app.config.js")).default;
appConfig.encryptionSecret ||= "0123456789abcdef0123456789abcdef";
const crypto = (await import("../src/lib/crypto.js")).default;
const Credential = (await import("../src/models/credential.model.v2.js")).default;
const Errors = (await import("../src/lib/errors.js")).default;
const { scopeFromRoles, runWithScope } = await import("../src/lib/resourceScope.js");
// the logger the model imports : vitest.config.js aliases this specifier to the mock
const logger = (await import("../lib/logger.js")).default;

const dbRow = (over = {}) => ({
  name: "db1", user: "app", password: crypto.encrypt("s3cret"), host: "db.local", port: 3306,
  db_name: "inventory", db_type: "mysql", secure: 1, is_database: 1, vault_path: null, ...over,
});

beforeEach(() => {
  Credential.getCache("credential")?.flushAll();
  rows = [];
  lookups = 0;
  vault.payload = {};
  vault.reads = 0;
  vault.last = null;
});

describe("resolveCredential", () => {
  test("decrypts the password and keeps the database settings of a database credential", async () => {
    rows = [dbRow()];
    const c = await Credential.resolveCredential("db1");
    assert.equal(c.password, "s3cret");
    assert.equal(c.db_name, "inventory");
    assert.equal(c.db_type, "mysql");
    assert.equal(c.multipleStatements, true);
    assert.equal("vault_path" in c, false);
  });

  test("drops the database settings of a plain credential", async () => {
    rows = [dbRow({ name: "api", is_database: 0 })];
    const c = await Credential.resolveCredential("api");
    for (const k of ["secure", "db_name", "db_type", "is_database", "multipleStatements"]) {
      assert.equal(k in c, false, `${k} must not be returned`);
    }
    assert.equal(c.user, "app");
  });

  test("the name is a regex and the fallback is used when it matches nothing", async () => {
    rows = [dbRow({ name: "default_db" })];
    const c = await Credential.resolveCredential("^prod_", "default_db");
    assert.equal(c.name, "default_db");
  });

  test("resolveByName finds the exact name only, its regex characters taken as they are", async () => {
    rows = [dbRow({ name: "dbXprod" }), dbRow({ name: "db.prod" }), dbRow({ name: "db.prod-old" })];
    assert.equal((await Credential.resolveByName("db.prod")).name, "db.prod");
    await assert.rejects(Credential.resolveByName("db.pro"), Errors.NotFoundError);
    await assert.rejects(Credential.resolveByName("db.*"), Errors.NotFoundError);
  });

  test("throws NotFoundError when neither matches", async () => {
    rows = [dbRow()];
    await assert.rejects(Credential.resolveCredential("nope", "neither"), Errors.NotFoundError);
  });

  test("a password that no longer decrypts comes back empty", async () => {
    rows = [dbRow({ password: "not-ciphertext" })];
    const c = await Credential.resolveCredential("db1");
    assert.equal(c.password, "");
  });

  test("returns a fresh object every call, so a caller reshaping it cannot poison the cache", async () => {
    rows = [dbRow()];
    const first = await Credential.resolveCredential("db1");
    delete first.db_type; // mysql.js strips fields like this
    first.password = "changed";
    const second = await Credential.resolveCredential("db1");
    assert.equal(second.db_type, "mysql");
    assert.equal(second.password, "s3cret");
    assert.equal(lookups, 1, "the row itself is cached");
  });

  test("user and password of a vault-backed row are read from vault on every call", async () => {
    rows = [dbRow({ vault_path: "secret/db1", password: null })];
    vault.payload = { username: "vaultuser", password: "vaultpw" };
    const c = await Credential.resolveCredential("db1");
    assert.equal(c.user, "vaultuser");
    assert.equal(c.password, "vaultpw");
    assert.equal(c.host, "db.local", "host stays that of the row");
    vault.payload = { username: "vaultuser", password: "rotated" };
    assert.equal((await Credential.resolveCredential("db1")).password, "rotated");
    assert.equal(vault.reads, 2);
    assert.equal(lookups, 1);
    assert.deepEqual(vault.last, { store: "vault", ref: "secret/db1" }, "vault_path reads the store named vault");
  });

  test("a row naming a secret store reads from it, and empty row fields are filled from the secret", async () => {
    rows = [dbRow({ secret_store: "cyberark", secret_ref: "Safe=db;Object=db1", password: null, host: "", port: null, db_name: "" })];
    vault.payload = { username: "pam", password: "pampw", host: "db.pam", port: 5432, db_name: "sales" };
    const c = await Credential.resolveCredential("db1");
    assert.deepEqual(vault.last, { store: "cyberark", ref: "Safe=db;Object=db1" });
    assert.equal(c.user, "pam");
    assert.equal(c.password, "pampw");
    assert.equal(c.host, "db.pam");
    assert.equal(c.port, 5432);
    assert.equal(c.db_name, "sales");
    for (const k of ["secret_store", "secret_ref", "vault_path"]) assert.equal(k in c, false, `${k} is not handed out`);
  });

  test("a secret never overrides a host the row sets", async () => {
    rows = [dbRow({ secret_store: "cyberark", secret_ref: "x", password: null })];
    vault.payload = { username: "pam", password: "pampw", host: "elsewhere", db_name: "other" };
    const c = await Credential.resolveCredential("db1");
    assert.equal(c.host, "db.local");
    assert.equal(c.db_name, "inventory");
  });

  test("an inline secret with a db_type is a database credential, without a row", async () => {
    vault.payload = { username: "dyn", password: "pw", address: "db.dyn", port: 5432, db_type: "postgres", database: "x" };
    const c = await Credential.resolveCredential("secret:vault:database/creds/ro");
    assert.deepEqual(vault.last, { store: "vault", ref: "database/creds/ro" });
    assert.equal(lookups, 0, "no row is looked up");
    assert.equal(c.user, "dyn");
    assert.equal(c.host, "db.dyn");
    assert.equal(c.db_type, "postgres");
    assert.equal(c.is_database, 1);
    assert.equal(c.multipleStatements, true);
  });

  test("an inline secret without a db_type passes the secret through", async () => {
    vault.payload = { username: "api", token: "t", tenant: "acme" };
    const c = await Credential.resolveCredential("vault:secret/api");
    assert.equal(c.user, "api");
    assert.equal(c.tenant, "acme");
    assert.equal("is_database" in c, false);
  });

  test("a deleted credential is not resolvable from the cache", async () => {
    rows = [dbRow({ id: 7 })];
    await Credential.resolveCredential("db1");
    assert.equal(await Credential.delete(7), true);
    assert.equal(rows.length, 0);
    await assert.rejects(Credential.resolveCredential("db1"), Errors.NotFoundError);
  });
});

// issue #1689 : "ops" used to find "ops_readonly", the first row whose name contained it
describe("a reference matches the whole name", () => {

  test("the exact name wins over an older credential whose name contains it", async () => {
    rows = [dbRow({ id: 6, name: "ops_readonly", user: "reader" }), dbRow({ id: 27, name: "ops", user: "admin" })];
    const c = await Credential.resolveCredential("ops");
    assert.equal(c.name, "ops");
    assert.equal(c.user, "admin");
  });

  test("a plain name never finds a credential that only contains it", async () => {
    rows = [dbRow({ name: "ops_readonly" })];
    await assert.rejects(Credential.resolveCredential("ops"), Errors.NotFoundError);
  });

  test("a regex matches whole names, the first row first", async () => {
    rows = [dbRow({ name: "my_veeam_server1" }), dbRow({ name: "veeam_server2" }), dbRow({ name: "veeam_server1" })];
    assert.equal((await Credential.resolveCredential("veeam_server[0-9]")).name, "veeam_server2");
    assert.equal((await Credential.resolveCredential("^ops$", "veeam_server1")).name, "veeam_server1");
  });

  test("a name holding regex characters finds itself", async () => {
    rows = [dbRow({ name: "a+b" }), dbRow({ name: "aab" })];
    assert.equal((await Credential.resolveCredential("a+b")).name, "a+b");
  });

  test("the fallback follows the same rule", async () => {
    rows = [dbRow({ name: "cluster10" }), dbRow({ name: "cluster1" })];
    assert.equal((await Credential.resolveCredential("cluster2", "cluster1")).name, "cluster1");
  });

  test("a part match is named in the server log only, never in the error", async () => {
    rows = [dbRow({ name: "ops_readonly" })];
    const warn = vi.spyOn(logger, "warning").mockImplementation(() => {});
    try {
      const err = await Credential.resolveCredential("ops").catch((e) => e);
      assert.ok(err instanceof Errors.NotFoundError);
      assert.doesNotMatch(err.message, /ops_readonly/);
      assert.ok(warn.mock.calls.some(([m]) => /'ops_readonly' contains it/.test(m)));
    } finally {
      warn.mockRestore();
    }
  });

  test("the scope check and the job find the same credential", async () => {
    rows = [dbRow({ name: "ops_readonly" }), dbRow({ name: "ops" })];
    const roles = [{ name: "ops", groups: [], credentials: ["ops"] }];
    const scope = scopeFromRoles({ username: "bob", roles: ["ops"] }, roles);
    const c = await runWithScope(scope, () => Credential.resolveCredential("ops"));
    assert.equal(c.name, "ops");
  });
});

describe("resolveCredentialMap", () => {
  test("resolves each key, honours the fallback and __self__, and skips what does not resolve", async () => {
    rows = [dbRow(), dbRow({ name: "fallback_db", user: "fb" })];
    const creds = await Credential.resolveCredentialMap(
      { a: "db1", b: "^missing$, fallback_db", self: "__self__", gone: "nothing" },
      { host: "af-db", user: "root", port: 3306, password: "pw" },
    );
    assert.equal(creds.a.user, "app");
    assert.equal(creds.b.user, "fb");
    assert.deepEqual(creds.self, { host: "af-db", user: "root", port: 3306, password: "pw" });
    assert.equal("gone" in creds, false, "an unresolvable credential is left out, not thrown");
  });

  test("an empty or missing map gives no credentials", async () => {
    assert.deepEqual(await Credential.resolveCredentialMap(undefined), {});
    assert.deepEqual(await Credential.resolveCredentialMap({}), {});
  });
});

describe("fnCredentials", () => {
  test("uses the fallback when the name matches nothing", async () => {
    rows = [dbRow({ name: "shared_api", is_database: 0 })];
    const { default: fn } = await import("../src/functions/default.js");
    const c = await fn.fnCredentials("team_api", "shared_api");
    assert.equal(c.name, "shared_api");
    assert.equal(c.password, "s3cret");
  });

  test("returns nothing, not an error, when nothing matches", async () => {
    const { default: fn } = await import("../src/functions/default.js");
    assert.equal(await fn.fnCredentials("nothing", "neither"), null, "as before 7.x: no throw, nothing returned");
  });
  // a role that lists secretStores limits an inline secret read from an expression as it limits
  // resolveCredential : fnCredentials used to read the store without asking the roles
  describe("an inline secret inside the roles' scope", () => {
    const roles = [
      { name: "default", groups: [] },
      { name: "ops", groups: [], secretStores: ["cyberark"] },
    ];
    const scope = () => scopeFromRoles({ username: "bob", roles: ["default", "ops"] }, roles);

    test("a store the roles do not list is refused, and never read", async () => {
      vault.payload = { username: "root", password: "pw" };
      const { default: fn } = await import("../src/functions/default.js");
      await assert.rejects(
        runWithScope(scope(), () => fn.fnCredentials("secret:otherstore:prod/root")),
        (e) => e instanceof Errors.AccessDeniedError && /secret store 'otherstore'/.test(e.message),
      );
      await assert.rejects(runWithScope(scope(), () => fn.fnCredentials("vault:prod/root")), /secret store 'vault'/);
      assert.equal(vault.reads, 0, "refused before the store is asked");
    });

    test("a store the roles list is read, its jq applied", async () => {
      vault.payload = { username: "svc", password: "pw", extra: "x" };
      const { default: fn } = await import("../src/functions/default.js");
      const c = await runWithScope(scope(), () => fn.fnCredentials("secret:cyberark:Safe=Linux;Object=svc", "", "{username, password}"));
      assert.equal(c.user, "svc");
      assert.equal(c.password, "pw");
      assert.equal(c.extra, undefined, "the jq reshaped the secret");
      assert.deepEqual(vault.last, { store: "cyberark", ref: "Safe=Linux;Object=svc" });
    });

    test("outside a scope every store is read, as before", async () => {
      vault.payload = { username: "root", password: "pw" };
      const { default: fn } = await import("../src/functions/default.js");
      const c = await fn.fnCredentials("secret:otherstore:prod/root");
      assert.equal(c.user, "root");
    });
  });
});
