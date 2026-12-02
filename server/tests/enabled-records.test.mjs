// The connections turned on or off (lib/enabledRecords.js) : a repository, a database, a secret
// store, a credential or a registry turned off is kept as it is but not used. A repository is
// neither pulled, pushed, reset nor written to, and nothing it holds is read (the forms folders,
// the inventories, the roles, the categories and the constants) ; a database is queried by no
// form, a secret store asked nothing, a credential resolved for no use, a registry neither built
// to nor pulled from. Each use is refused with a 409 naming it as disabled.
import { test, vi } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ------------------------------------------------------------------
// THE DATABASE : a table each, read as the models read them
// ------------------------------------------------------------------

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "af-enabled-"));
const TABLES = {
  // on, off, and one from before the flag (NULL : on)
  repositories: [
    { id: 1, name: "on", status: "success", enabled: 1, use_for_forms: 1, use_for_inventories: 1, use_for_constants: 1 },
    { id: 2, name: "off", status: "success", enabled: 0, use_for_forms: 1, use_for_inventories: 1, use_for_constants: 1 },
    { id: 3, name: "old", status: "success", enabled: null, use_for_forms: 1, use_for_inventories: 1 },
  ],
  databases: [{ id: 1, name: "cmdb-off", credential: "db-login", enabled: 0 }],
  registries: [{ id: 1, name: "ghcr-off", url: "ghcr.io", credential: null, tls_verify: 1, enabled: 0 }],
  secret_stores: [{ id: 1, name: "vault-off", type: "vault", url: "https://vault.example.com", enabled: 0 }],
  credentials: [{ id: 1, name: "login-off", user: "u", password: "", credential_type: "userpass", enabled: 0 }],
};
// every statement run, to say what a refusal did not do
const STATEMENTS = [];
const on = (r) => r.enabled === undefined || r.enabled === null || !!Number(r.enabled);

/**
 * The rows a SELECT reads : its table's, by name (or a name pattern), by the usage flags of its
 * WHERE, the enabled ones only when it asks for them.
 *
 * Args:
 *   sql (string): the statement.
 *   params (any[]): its parameters.
 *
 * Returns:
 *   object[]: the rows.
 */
function select(sql, params) {
  const table = /FROM AnsibleForms\.`?(\w+)`?/.exec(sql)?.[1];
  let rows = [...(TABLES[table] || [])];
  const where = sql.split(/ WHERE /)[1] || "";
  if (/name = \?/.test(where)) rows = rows.filter((r) => r.name === params[0]);
  if (/name REGEXP \?/.test(where)) rows = rows.filter((r) => new RegExp(params[0]).test(r.name));
  const flags = where.match(/use_for_\w+/g);
  if (flags) rows = rows.filter((r) => flags.some((f) => Number(r[f])));
  if (where.includes("COALESCE(enabled, 1) = 1")) rows = rows.filter(on);
  return rows.map((r) => ({ ...r }));
}

vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params = []) => {
      STATEMENTS.push(sql);
      if (/^\s*SELECT/i.test(sql)) return select(sql, Array.isArray(params) ? params : [params]);
      return { affectedRows: 1 };
    },
  },
}));
vi.mock("../src/models/repo.model.js", () => {
  const folderOf = (name) => path.join(ROOT, name);
  return { default: { folderOf, checkoutOf: folderOf, assertFolder: () => {}, setPath: () => {}, pathOf: () => "", isValidName: () => true, hasChanges: async () => false }, repoFolder: folderOf };
});
vi.mock("../src/lib/logger.js", async () => await import("./__mocks__/logger.js"));
vi.mock("../config/app.config.js", async () => await import("./__mocks__/app.config.js"));

const { ENABLED, isEnabled, assertEnabled, disabledMessage, enabledValue, ENABLED_TABLES } = await import("../src/lib/enabledRecords.js");
const { default: Errors } = await import("../src/lib/errors.js");
const { default: Repository } = await import("../src/models/repository.model.js");
const { keySources } = await import("../src/lib/configKeys.js");
const { default: Database } = await import("../src/models/database.model.js");
const { default: Registry } = await import("../src/models/registry.model.js");
const { default: Credential } = await import("../src/models/credential.model.v2.js");
const { getStore, checkStore } = await import("../src/secrets/providers/index.js");

/**
 * Checks a promise is refused as a disabled record : a 409 naming it.
 *
 * Args:
 *   promise (Promise): the use.
 *   message (string): the refusal's words.
 */
async function refused(promise, message) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof Errors.ConflictError, `a ConflictError, not ${e?.constructor?.name}: ${e?.message}`);
    assert.equal(e.status, 409);
    assert.equal(e.message, message);
    return true;
  });
}

// ------------------------------------------------------------------
// THE SHARED CHECKS
// ------------------------------------------------------------------

test("on by default : a record without the flag, or from before it, is enabled", () => {
  assert.equal(isEnabled({}), true);
  assert.equal(isEnabled({ enabled: null }), true);
  assert.equal(isEnabled({ enabled: 1 }), true);
  assert.equal(isEnabled({ enabled: 0 }), false);
  assert.equal(isEnabled({ enabled: "false" }), false);
  assert.equal(enabledValue(undefined), 1);
  assert.equal(enabledValue(false), 0);
  assert.equal(ENABLED, "COALESCE(enabled, 1) = 1");
  assert.deepEqual(ENABLED_TABLES, ["repositories", "databases", "secret_stores", "credentials", "registries"]);
});

test("a disabled record is refused with a 409 naming it ; an enabled one goes on", () => {
  assert.equal(disabledMessage("secretStore", "v"), "The secret store 'v' is disabled");
  assert.throws(() => assertEnabled("database", { name: "x", enabled: 0 }), /The database 'x' is disabled/);
  assert.deepEqual(assertEnabled("database", { name: "x", enabled: 1 }), { name: "x", enabled: 1 });
  // nothing to check without a record : its caller says it is missing
  assert.equal(assertEnabled("database", null), null);
});

// ------------------------------------------------------------------
// A REPOSITORY TURNED OFF
// ------------------------------------------------------------------

test("a repository turned off is not pulled, pushed nor reset : refused before git runs", async () => {
  const message = "The repository 'off' is disabled";
  STATEMENTS.length = 0;
  await refused(Repository.pull("off"), message);
  await refused(Repository.clone("off"), message);
  await refused(Repository.sync("off", "admin"), message);
  await refused(Repository.reset("off"), message);
  // never claimed : its status is not set to running
  assert.equal(STATEMENTS.some((s) => /set status = 'running'/.test(s)), false);
});

test("a repository turned off is not saved into : the Designer's write claim refused", async () => {
  await refused(Repository.claimForWrite("off"), "The repository 'off' is disabled");
  // an enabled one is claimed (its prior status given back on release)
  assert.equal(await Repository.claimForWrite("on"), "success");
});

test("a repository turned off is not read : its forms folders, its inventories, its keys", async () => {
  const forms = (await Repository.getFormsFolders()).map((f) => f.name);
  assert.deepEqual(forms, ["on", "old"]);
  const inventories = (await Repository.getInventoryRoots()).map((r) => r.repository);
  assert.deepEqual(inventories, [null, "old", "on"]);
  // the constants : from the enabled repository, never the disabled one using them too
  const constants = (await keySources()).filter((s) => s.key === "constants").map((s) => s.repository);
  assert.equal(constants.includes("off"), false);
  assert.ok(constants.includes("on"));
});

test("a repository turned off is not pulled on its schedule nor at the app's start", () => {
  const read = (f) => fs.readFileSync(path.join(import.meta.dirname, "..", f), "utf8");
  assert.match(read("src/services/cron.service.js"), /WHERE cron<>'' AND \$\{ENABLED\}/);
  assert.match(read("src/init/index.js"), /WHERE rebase_on_start=1 AND \$\{ENABLED\}/);
});

// ------------------------------------------------------------------
// A DATABASE, A REGISTRY, A SECRET STORE, A CREDENTIAL TURNED OFF
// ------------------------------------------------------------------

test("a database turned off is queried by no form : its dbConfig name refused", async () => {
  await refused(Database.credentialFor("cmdb-off"), "The database 'cmdb-off' is disabled");
});

test("a registry turned off is neither built to, pulled from nor tested", async () => {
  await refused(Registry.loginOf("ghcr-off"), "The registry 'ghcr-off' is disabled");
  await refused(Registry.check("ghcr-off"), "The registry 'ghcr-off' is disabled");
});

test("a secret store turned off is asked nothing : its credentials do not resolve, its test refused", async () => {
  await refused(getStore("vault-off"), "The secret store 'vault-off' is disabled");
  await refused(checkStore(TABLES.secret_stores[0]), "The secret store 'vault-off' is disabled");
});

test("a credential turned off is resolved for no use", async () => {
  await refused(Credential.resolveCredential("^login-off$"), "The credential 'login-off' is disabled");
  await refused(Credential.resolveByName("login-off"), "The credential 'login-off' is disabled");
});
