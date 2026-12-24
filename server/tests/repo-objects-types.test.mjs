// The object types on the engine (lib/repoObjects) beyond the credentials and the runners : secret
// stores, databases, notification channels, SSO providers, LDAP directories, syslog servers and
// labels. Each
// type runs the same table of cases, on the shared fixture :
//   a pull       makes its object from its file, linked to it, in the seed's format
//   secrets      a plain one refused (the types that have secrets)
//   references   an object whose credential is not there yet waits (the types that name one)
//   activation   an object of the app written to its folder, without its secrets
//   write-back   an edit in the app rewrites only the changed field
//   deactivation unlinked, kept in the app
// and what is new on the engine : the main LDAP directory is never deleted, its file removed
// refused ; the labels and the directories keep their places, a move rewriting them.
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

vi.mock("../src/models/db.model.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).db }));
vi.mock("../src/models/repo.model.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).repo }));
vi.mock("../src/models/repository.model.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).repository }));
vi.mock("../src/lib/crypto.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).crypto }));
vi.mock("../src/lib/logger.js", async () => await import("./__mocks__/logger.js"));
// what a save tells the rest of the app (the header's labels, the sign-in providers) : nothing here
vi.mock("../src/routes/v2/app.routes.js", () => ({ forgetAppDefaults: () => {} }));
vi.mock("../src/lib/liveEvents.js", () => ({ publish: () => {} }));
// a runner's RTE told its settings : nothing here
vi.mock("../src/runners/rteHub.js", () => ({ socketState: () => null, isSocketRunner: () => false, dropSocket: () => {}, pushSettings: () => {} }));

const fx = await import("./fixtures/repoObjects.mjs");
const { default: RepoObjects } = await import("../src/lib/repoObjects/index.js");
const { default: CrudModel } = await import("../src/models/crud.model.js");
// the sign-in providers read again after a change : nothing here
for (const auth of ["auth_entraid", "auth_oidc"]) (await import(`../src/auth/${auth}.js`)).default.initialize = async () => {};

/**
 * Calls a controller as a request of an admin would.
 *
 * Args:
 *   handler (function): the controller's function.
 *   req (object): { body, params }.
 *
 * Returns:
 *   Promise<object>: { status, data }.
 */
function asAdmin(handler, { body = {}, params = {} } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) {
        this.statusCode = c;
        return this;
      },
      json(data) {
        resolve({ status: this.statusCode, data });
        return this;
      },
    };
    handler({ body, params, headers: {}, query: {}, user: { user: { username: "admin", roles: ["admin"], options: { showSettings: true } } } }, res);
  });
}

// ─── the types, as the table of cases reads them ───────────────────────────────
//   key, repo (its repository, flag), folder, table : where it lives
//   file      a valid file, naming its credential when it names one
//   check     what its row then holds
//   secret    a secret field (a plain value refused), when it has one
//   app       an object of the app (activation), its secret set when it has one
//   edit      a field an edit in the app changes, and its new value
const TYPES = [
  {
    key: "secret_stores",
    folder: "secret-stores",
    table: "secret_stores",
    file: { name: "vault", type: "vault", credential: "vault-token", kv_version: 2 },
    check: (r) => assert.equal(r.credential, "vault-token"),
    secret: "token",
    app: { id: 30, name: "app-vault", type: "vault", url: "https://vault", token: "enc:tok", description: "" },
    edit: ["description", "the main vault"],
  },
  {
    key: "registries",
    folder: "registries",
    table: "registries",
    file: { name: "ghcr", description: "The team's images", url: "ghcr.io/myorg", credential: "ghcr-login" },
    check: (r) => assert.deepEqual([r.url, r.credential, r.description], ["ghcr.io/myorg", "ghcr-login", "The team's images"]),
    app: { id: 30, name: "lab", url: "registry.lab.example.com:5000", credential: null, tls_verify: 0, description: "", managed: 0 },
    edit: ["description", "the lab registry"],
  },
  {
    key: "databases",
    folder: "databases",
    table: "databases",
    file: { name: "cmdb", description: "The CMDB", credential: "cmdb-login" },
    check: (r) => assert.deepEqual([r.credential, r.description], ["cmdb-login", "The CMDB"]),
    app: { id: 30, name: "inventory", credential: "cmdb-login", description: "", managed: 0 },
    edit: ["description", "the inventory database"],
  },
  {
    key: "notifications",
    folder: "notifications",
    table: "notification_channels",
    file: { name: "mail", type: "mail", credential: "smtp-login", from_address: "af@example.com" },
    check: (r) => assert.equal(r.from_address, "af@example.com"),
    secret: "webhook_url",
    app: { id: 30, name: "teams", type: "teams", webhook_url: "enc:https://hook", enabled: 1, description: "" },
    edit: ["description", "the team's channel"],
  },
  {
    key: "sso",
    folder: "sso",
    table: "oauth2_providers",
    file: { name: "corp", provider: "entraid", credential: "corp-client", enable: false },
    // Microsoft Entra ID : entraid in its file, azuread stored
    check: (r) => assert.deepEqual([r.credential, r.provider], ["corp-client", "azuread"]),
    secret: "client_secret",
    app: { id: 30, name: "google", provider: "oidc", issuer: "https://accounts.google.com", client_id: "id", client_secret: "enc:sec", enable: 0 },
    edit: ["scope", "openid email"],
  },
  {
    key: "ldap",
    folder: "ldap",
    table: "ldap",
    file: { name: "corp", credential: "corp-bind", search_base: "dc=corp", username_attribute: "sAMAccountName", position: 2 },
    check: (r) => assert.equal(r.search_base, "dc=corp"),
    secret: "bind_user_pw",
    app: { id: 30, name: "emea", position: 3, server: "ldap.emea", port: 636, bind_user_dn: "cn=bind", bind_user_pw: "enc:pw", search_base: "dc=emea" },
    edit: ["search_base", "dc=emea,dc=corp"],
  },
  {
    key: "syslog",
    folder: "syslog",
    table: "syslog_servers",
    file: { name: "siem", host: "siem.example.com", port: 514, protocol: "udp4", receives: "audit" },
    check: (r) => assert.equal(r.receives, "audit"),
    app: { id: 30, name: "local", host: "localhost", port: 514, protocol: "udp4", level: "info", type: "BSD", receives: "both", enabled: 1, description: "" },
    edit: ["level", "warning"],
  },
  {
    key: "tracing",
    folder: "tracing",
    table: "trace_collectors",
    file: { name: "tempo", url: "https://tempo.example.com", credential: "tempo-token", sample_percent: 10, enabled: false },
    check: (r) => assert.deepEqual([r.credential, r.sample_percent, r.enabled], ["tempo-token", 10, 0]),
    app: { id: 30, name: "jaeger", url: "http://jaeger:4318", sample_percent: 100, enabled: 1, description: "" },
    edit: ["sample_percent", 50],
  },
  {
    key: "labels",
    folder: "labels",
    table: "labels",
    file: { name: "PRODUCTION", color: "red", position: 1 },
    check: (r) => assert.equal(r.color, "red"),
    app: { id: 30, name: "EU", color: "blue", enabled: 1, position: 2 },
    edit: ["color", "green"],
  },
];

// the credentials the files name, each of the kind its model checks
const CREDENTIALS = [
  { id: 1, name: "vault-token", credential_type: "vault", url: "https://vault.example.com", password: "enc:t" },
  { id: 2, name: "smtp-login", credential_type: "smtp", host: "smtp.example.com", port: 587, password: "enc:p" },
  { id: 3, name: "corp-client", credential_type: "entraid", tenant_id: "contoso.onmicrosoft.com", user: "app-id", password: "enc:s" },
  { id: 4, name: "corp-bind", credential_type: "ldap", host: "ldap.corp", port: 636, user: "cn=bind", password: "enc:b" },
  { id: 5, name: "cmdb-login", credential_type: "database", db_type: "mysql", host: "db.corp", port: 3306, user: "af", password: "enc:d" },
  { id: 6, name: "ghcr-login", credential_type: "registry", user: "pusher", password: "enc:r" },
  { id: 7, name: "tempo-token", credential_type: "tracing", password: "enc:k" },
];

// the main directory there always is
const MAIN = { id: 1, name: "main", position: 1, server: "ldap.main", port: 389, bind_user_dn: "cn=admin", bind_user_pw: "enc:m", search_base: "dc=main", enable: 0 };

// the repository of each type, one each
const flag = (key) => `use_for_${key}`;
const repoOf = (key) => `${key}-repo`;

beforeEach(() => {
  process.env.HOOK_URL = "https://hook.example.com/x";
  fx.reset({
    repositories: TYPES.map((t, i) => ({ id: i + 1, name: repoOf(t.key), uri: "https://git/x.git", [flag(t.key)]: 1 })),
    credentials: CREDENTIALS,
    ldap: [{ ...MAIN }],
  });
  // the columns' defaults, as information_schema gives them (MariaDB quotes a text)
  fx.state.columns.syslog_servers = [
    { name: "protocol", value: "'udp4'", nullable: "NO" },
    { name: "level", value: "'info'", nullable: "NO" },
    { name: "type", value: "NULL", nullable: "YES" },
    { name: "receives", value: "'both'", nullable: "NO" },
  ];
  fx.state.columns.trace_collectors = [{ name: "sample_percent", value: "100", nullable: "NO" }];
  fx.state.columns.ldap = [{ name: "position", value: "1", nullable: "NO" }];
  fx.state.columns.labels = [{ name: "position", value: "0", nullable: "NO" }, { name: "color", value: "'grey'", nullable: "NO" }];
  CrudModel.flushAllLocal();
});

describe.each(TYPES)("$key", (type) => {
  const repo = repoOf(type.key);
  const desc = () => RepoObjects.descriptorOf(type.key);

  test("a pull makes its object from its file, linked to it", async () => {
    fx.writeEntry(repo, `${type.folder}/a.yaml`, type.key, type.file);
    const summary = await RepoObjects.syncRepository(await desc(), repo);
    assert.deepEqual(summary.refused, []);
    assert.equal(summary.created, 1);
    const row = fx.rowNamed(type.table, type.file.name);
    assert.equal(row.repository, repo);
    assert.equal(row.repo_file, `${type.folder}/a.yaml`);
    type.check(row);
  });

  test("activation : the app's object written to <key>.yaml, without its secret ; deactivation unlinks it", async () => {
    fx.state.tables[type.table].push({ ...type.app });
    const report = await RepoObjects.activate(await desc(), repo);
    assert.ok(report.written.includes(type.app.name), JSON.stringify(report));
    assert.equal(report.file, `${type.key}.yaml`);
    const file = fx.readEntry(repo, `${type.key}.yaml`, type.key, type.app.name);
    assert.ok(file, fx.textOf(repo, `${type.key}.yaml`));
    if (type.secret) {
      assert.equal(file[type.secret], undefined);
      assert.ok(report.withoutSecret.includes(type.app.name));
    }
    assert.equal(fx.rowNamed(type.table, type.app.name).repository, repo);
    const off = await RepoObjects.deactivate(await desc(), repo);
    assert.ok(off.unlinked >= 1);
    assert.equal(fx.rowNamed(type.table, type.app.name).repository, null);
  });

  test("an edit in the app rewrites only the changed field", async () => {
    fx.writeEntry(repo, `${type.folder}/a.yaml`, type.key, type.file);
    await RepoObjects.syncRepository(await desc(), repo);
    const row = fx.rowNamed(type.table, type.file.name);
    const before = { ...row };
    row[type.edit[0]] = type.edit[1];
    CrudModel.flushAllLocal();
    assert.equal(await RepoObjects.appUpdated(type.key, before, row.id), true);
    assert.deepEqual(fx.readEntry(repo, `${type.folder}/a.yaml`, type.key)[0], { ...type.file, [type.edit[0]]: type.edit[1] });
  });

  test("a pull of the file it made changes nothing : what the file leaves out is not the model's own choice", async () => {
    const file = { ...type.file };
    delete file.position;
    fx.writeEntry(repo, `${type.folder}/a.yaml`, type.key, file);
    assert.equal((await RepoObjects.syncRepository(await desc(), repo)).created, 1);
    CrudModel.flushAllLocal();
    const second = await RepoObjects.syncRepository(await desc(), repo);
    assert.equal(second.updated, 0, JSON.stringify(second));
    assert.equal(second.unchanged, 1);
  });
});

describe.each(TYPES.filter((t) => t.secret))("$key : its secret", (type) => {
  const repo = repoOf(type.key);
  const desc = () => RepoObjects.descriptorOf(type.key);

  test("a plain secret is refused, an ${ENV} one taken", async () => {
    fx.writeEntry(repo, `${type.folder}/plain.yaml`, type.key, { ...type.file, [type.secret]: "plain-text" });
    const summary = await RepoObjects.syncRepository(await desc(), repo);
    assert.match(summary.refused[0].reasons[0], new RegExp(`${type.secret} must be an \\$\\{ENV\\} reference`));
    fx.writeEntry(repo, `${type.folder}/plain.yaml`, type.key, { ...type.file, [type.secret]: "${HOOK_URL}" });
    assert.equal((await RepoObjects.syncRepository(await desc(), repo)).refused.length, 0);
  });
});

describe.each(TYPES.filter((t) => t.file.credential))("$key : its credential", (type) => {
  const repo = repoOf(type.key);
  const desc = () => RepoObjects.descriptorOf(type.key);

  test("its credential not there yet : it waits", async () => {
    fx.state.tables.credentials = [];
    fx.writeEntry(repo, `${type.folder}/a.yaml`, type.key, type.file);
    const summary = await RepoObjects.syncRepository(await desc(), repo);
    assert.equal(summary.created, 0);
    assert.match(summary.waiting[0].reasons[0], new RegExp(`waits for the credential '${type.file.credential}'`));
  });
});

describe("what the new types bring to the engine", () => {
  test("the main LDAP directory is never deleted : its entry removed is refused, it stays linked", async () => {
    fx.writeEntry(repoOf("ldap"), "ldap/main.yaml", "ldap", { name: "main", search_base: "dc=git" });
    const first = await RepoObjects.syncRepository(await RepoObjects.descriptorOf("ldap"), repoOf("ldap"));
    assert.deepEqual(first.matched, ["main"], "a file named main takes the main directory over");
    assert.equal(fx.rowNamed("ldap", "main").search_base, "dc=git");
    assert.equal(fx.rowNamed("ldap", "main").bind_user_pw, "enc:m", "its password kept from the database");
    fx.removeFile(repoOf("ldap"), "ldap", "main.yaml");
    const summary = await RepoObjects.syncRepository(await RepoObjects.descriptorOf("ldap"), repoOf("ldap"));
    assert.equal(summary.deleted, 0);
    assert.match(summary.refused[0].reasons[0], /the directory 'main' is never deleted \(turn it off instead\): kept, and still linked/);
    assert.equal(fx.rowNamed("ldap", "main").repository, repoOf("ldap"));
  });

  test("an LDAP directory edited in the app : a bind password git takes from the environment, or an entry gone from git, refused", async () => {
    const { default: Ldap } = await import("../src/models/ldap.model.js");
    process.env.LDAP_BIND = "from-env";
    fx.writeEntry(repoOf("ldap"), "ldap/emea.yaml", "ldap", { name: "emea", server: "ldap.emea", bind_user_dn: "cn=bind", bind_user_pw: "${LDAP_BIND}", search_base: "dc=emea" });
    await RepoObjects.syncRepository(await RepoObjects.descriptorOf("ldap"), repoOf("ldap"));
    const emea = { ...fx.rowNamed("ldap", "emea") };
    await assert.rejects(Ldap.updateById(emea.id, { bind_user_pw: fx.crypto.encrypt("typed") }), (e) => e.status === 409 && /bind_user_pw: \$\{LDAP_BIND\}/.test(e.message));
    assert.equal(fx.rowNamed("ldap", "emea").bind_user_pw, emea.bind_user_pw, "nothing written");
    // the main directory's entry removed in git (kept, never deleted) : an edit refused
    fx.writeEntry(repoOf("ldap"), "ldap/main.yaml", "ldap", { name: "main", search_base: "dc=git" });
    await RepoObjects.syncRepository(await RepoObjects.descriptorOf("ldap"), repoOf("ldap"));
    fx.removeFile(repoOf("ldap"), "ldap", "main.yaml");
    await RepoObjects.syncRepository(await RepoObjects.descriptorOf("ldap"), repoOf("ldap"));
    await assert.rejects(Ldap.updateById(MAIN.id, { search_base: "dc=app" }), (e) => e.status === 409 && /no entry in repository/.test(e.message));
    assert.equal(fx.rowNamed("ldap", "main").search_base, "dc=git");
    // a pull's own update is never refused
    await Ldap.updateById(MAIN.id, { search_base: "dc=pulled" }, { fromRepo: true });
    assert.equal(fx.rowNamed("ldap", "main").search_base, "dc=pulled");
  });

  test("the labels keep their places : written in their order, a move rewrites the places in their entries", async () => {
    fx.state.tables.labels.push(
      { id: 41, name: "Second", color: "blue", enabled: 1, position: 2 },
      { id: 40, name: "First", color: "red", enabled: 1, position: 1 },
    );
    const report = await RepoObjects.activate(await RepoObjects.descriptorOf("labels"), repoOf("labels"));
    assert.deepEqual(report.written, ["First", "Second"]);
    // in their order in labels.yaml
    assert.deepEqual(fx.readEntry(repoOf("labels"), "labels.yaml", "labels").map((l) => [l.name, l.position]), [["First", 1], ["Second", 2]]);
    // moved in the app : the places swap, both files follow
    const before = fx.state.tables.labels.map((r) => ({ ...r }));
    fx.rowNamed("labels", "First").position = 2;
    fx.rowNamed("labels", "Second").position = 1;
    CrudModel.flushAllLocal();
    await RepoObjects.appChangedRows("labels", before);
    assert.equal(fx.readEntry(repoOf("labels"), "labels.yaml", "labels", "First").position, 2);
    assert.equal(fx.readEntry(repoOf("labels"), "labels.yaml", "labels", "Second").position, 1);
    // and a pull of them changes nothing
    CrudModel.flushAllLocal();
    assert.equal((await RepoObjects.syncRepository(await RepoObjects.descriptorOf("labels"), repoOf("labels"))).unchanged, 2);
  });

  test("a credential any of them names cannot lose its file", async () => {
    fx.state.tables.credentials = [];
    fx.state.tables.repositories.push({ id: 99, name: "creds", use_for_credentials: 1 });
    fx.writeEntry("creds", "credentials/corp-bind.yaml", "credentials", { name: "corp-bind", credential_type: "ldap", host: "ldap.corp" });
    const credentials = await RepoObjects.descriptorOf("credentials");
    await RepoObjects.syncRepository(credentials, "creds");
    fx.state.tables.ldap.push({ id: 5, name: "corp", credential: "corp-bind" });
    fx.removeFile("creds", "credentials", "corp-bind.yaml");
    const summary = await RepoObjects.syncRepository(credentials, "creds");
    assert.match(summary.refused[0].reasons[0], /LDAP directory 'corp' still uses 'corp-bind'/);
  });
});

describe("a database names a credential of type database", () => {
  const repo = repoOf("databases");
  const desc = () => RepoObjects.descriptorOf("databases");

  test("a credential of another type is refused, nothing made", async () => {
    fx.writeEntry(repo, "databases/a.yaml", "databases", { name: "cmdb", credential: "corp-bind" });
    const summary = await RepoObjects.syncRepository(await desc(), repo);
    assert.equal(summary.created, 0);
    assert.match(JSON.stringify(summary.refused), /credential of type database: 'corp-bind' is ldap/);
    assert.equal(fx.rowNamed("databases", "cmdb"), undefined);
  });

  test("the credential it connects with cannot lose its file", async () => {
    fx.state.tables.credentials = [];
    fx.state.tables.repositories.push({ id: 99, name: "creds", use_for_credentials: 1 });
    fx.writeEntry("creds", "credentials/cmdb-login.yaml", "credentials", { name: "cmdb-login", credential_type: "database", db_type: "mysql", host: "db.corp" });
    const credentials = await RepoObjects.descriptorOf("credentials");
    await RepoObjects.syncRepository(credentials, "creds");
    fx.writeEntry(repo, "databases/a.yaml", "databases", { name: "cmdb", credential: "cmdb-login" });
    assert.equal((await RepoObjects.syncRepository(await desc(), repo)).created, 1);
    fx.removeFile("creds", "credentials", "cmdb-login.yaml");
    const summary = await RepoObjects.syncRepository(credentials, "creds");
    assert.match(summary.refused[0].reasons[0], /database 'cmdb' still uses 'cmdb-login'/);
  });
});

describe("a database saved in the app : its repository follows", () => {
  test("made, edited and deleted through its API : its entry written, rewritten and removed", async () => {
    const { default: controller } = await import("../src/controllers/v2/database.controller.js");
    const repo = repoOf("databases");
    fx.cloneEmpty(repo);
    // made : a new entry, in databases.yaml
    const made = await asAdmin(controller.create, { body: { name: "cmdb", description: "The CMDB", credential: "cmdb-login" } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.deepEqual(fx.readEntry(repo, "databases.yaml", "databases", "cmdb"), { name: "cmdb", description: "The CMDB", credential: "cmdb-login" });
    const row = fx.rowNamed("databases", "cmdb");
    assert.equal(row.repository, repo);
    // edited : its changed field rewritten
    CrudModel.flushAllLocal();
    const edited = await asAdmin(controller.update, { body: { description: "The new CMDB" }, params: { id: String(row.id) } });
    assert.ok(edited.status < 300, JSON.stringify(edited.data));
    assert.equal(fx.readEntry(repo, "databases.yaml", "databases", "cmdb").description, "The new CMDB");
    // deleted : its entry goes, and the file it empties
    CrudModel.flushAllLocal();
    const deleted = await asAdmin(controller.delete, { params: { id: String(row.id) } });
    assert.ok(deleted.status < 300, JSON.stringify(deleted.data));
    assert.equal(fx.rowNamed("databases", "cmdb"), undefined);
    assert.equal(fx.exists(repo, "databases.yaml"), false);
  });
});

describe("a registry names a credential of type registry, or none", () => {
  const repo = repoOf("registries");
  const desc = () => RepoObjects.descriptorOf("registries");

  test("a credential of another type is refused, nothing made ; a public one names none", async () => {
    fx.writeEntry(repo, "registries/a.yaml", "registries", { name: "ghcr", url: "ghcr.io/myorg", credential: "corp-bind" });
    const summary = await RepoObjects.syncRepository(await desc(), repo);
    assert.equal(summary.created, 0);
    assert.match(JSON.stringify(summary.refused), /credential of type registry: 'corp-bind' is ldap/);
    assert.equal(fx.rowNamed("registries", "ghcr"), undefined);
    fx.writeEntry(repo, "registries/a.yaml", "registries", { name: "quay", url: "https://quay.io/team/" });
    assert.equal((await RepoObjects.syncRepository(await desc(), repo)).created, 1);
    // its address in its canonical shape, its TLS check on
    assert.equal(fx.rowNamed("registries", "quay").url, "quay.io/team");
    assert.equal(Number(fx.rowNamed("registries", "quay").tls_verify), 1);
  });

  test("an address that is no registry's is refused", async () => {
    fx.writeEntry(repo, "registries/a.yaml", "registries", { name: "bad", url: "ftp://files.example.com" });
    const summary = await RepoObjects.syncRepository(await desc(), repo);
    assert.equal(summary.created, 0);
    assert.match(JSON.stringify(summary.refused), /reached over https/);
  });

  test("made, edited and deleted through its API : its entry written, rewritten and removed", async () => {
    const { default: controller } = await import("../src/controllers/v2/registry.controller.js");
    fx.cloneEmpty(repo);
    const made = await asAdmin(controller.create, { body: { name: "ghcr", url: "ghcr.io/myorg", credential: "ghcr-login" } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.deepEqual(fx.readEntry(repo, "registries.yaml", "registries", "ghcr"), { name: "ghcr", url: "ghcr.io/myorg", credential: "ghcr-login" });
    const row = fx.rowNamed("registries", "ghcr");
    CrudModel.flushAllLocal();
    const edited = await asAdmin(controller.update, { body: { tls_verify: false }, params: { id: String(row.id) } });
    assert.ok(edited.status < 300, JSON.stringify(edited.data));
    assert.equal(fx.readEntry(repo, "registries.yaml", "registries", "ghcr").tls_verify, false);
    CrudModel.flushAllLocal();
    const deleted = await asAdmin(controller.delete, { params: { id: String(row.id) } });
    assert.ok(deleted.status < 300, JSON.stringify(deleted.data));
    assert.equal(fx.rowNamed("registries", "ghcr"), undefined);
  });
});

describe("a value as the database gives it", () => {
  test("an SSO provider's extra, a JSON column read back parsed : written as its JSON text, the next pull unchanged", async () => {
    fx.state.tables.oauth2_providers.push({ id: 30, name: "google", provider: "oidc", issuer: "https://accounts.google.com", client_id: "id", client_secret: "enc:sec", enable: 1, extra: { prompt: "login" } });
    const desc = await RepoObjects.descriptorOf("sso");
    await RepoObjects.activate(desc, repoOf("sso"));
    assert.equal(fx.readEntry(repoOf("sso"), "sso.yaml", "sso", "google").extra, '{"prompt":"login"}');
    CrudModel.flushAllLocal();
    const summary = await RepoObjects.syncRepository(desc, repoOf("sso"));
    assert.deepEqual(summary.refused, []);
    assert.equal(summary.unchanged, 1);
  });
});

describe("an SSO provider's type : entraid in a file, azuread stored", () => {
  const repo = repoOf("sso");
  const desc = () => RepoObjects.descriptorOf("sso");
  const entra = (name, provider) => ({ name, provider, credential: "corp-client", enable: false });

  test("provider: entraid is read as azuread, the next pull unchanged, nothing said", async () => {
    fx.writeEntry(repo, "sso/corp.yaml", "sso", entra("corp", "entraid"));
    const first = await RepoObjects.syncRepository(await desc(), repo);
    assert.deepEqual(first.refused, []);
    assert.equal(fx.rowNamed("oauth2_providers", "corp").provider, "azuread");
    assert.deepEqual(first.notes, []);
    CrudModel.flushAllLocal();
    const second = await RepoObjects.syncRepository(await desc(), repo);
    assert.equal(second.unchanged, 1, JSON.stringify(second));
  });

  test("provider: azuread is still read the same, the pull saying once that it is deprecated", async () => {
    fx.writeEntry(repo, "sso/corp.yaml", "sso", entra("corp", "azuread"));
    fx.writeEntry(repo, "sso/emea.yaml", "sso", entra("emea", "azuread"));
    const summary = await RepoObjects.syncRepository(await desc(), repo);
    assert.equal(summary.created, 2);
    assert.deepEqual(["corp", "emea"].map((n) => fx.rowNamed("oauth2_providers", n).provider), ["azuread", "azuread"]);
    const said = summary.notes.filter((n) => /provider: azuread is deprecated/.test(n));
    assert.deepEqual(said, ["Deprecated: provider: azuread is deprecated since 7.8.0 and removed in 8: read as provider: entraid, declare that instead"]);
    const { summaryText } = await import("../src/lib/repoObjects/engine.js");
    assert.match(summaryText(await desc(), summary), /Deprecated: provider: azuread is deprecated/);
  });

  test("the app writes entraid : a provider of the app activated, and one turned to Entra ID in the app", async () => {
    fx.state.tables.oauth2_providers.push({ id: 30, name: "corp", provider: "azuread", tenant_id: "contoso.com", client_id: "id", client_secret: "enc:s", enable: 0 });
    await RepoObjects.activate(await desc(), repo);
    assert.equal(fx.readEntry(repo, "sso.yaml", "sso", "corp").provider, "entraid");
    // an Open ID provider of a file, made an Entra ID one in the app : its entry says entraid
    process.env.SSO_SECRET = "s";
    fx.writeEntry(repo, "sso/google.yaml", "sso", { name: "google", provider: "oidc", issuer: "https://idp", client_id: "id", client_secret: "${SSO_SECRET}", enable: false });
    assert.deepEqual((await RepoObjects.syncRepository(await desc(), repo)).refused, []);
    const row = fx.rowNamed("oauth2_providers", "google");
    const before = { ...row };
    Object.assign(row, { provider: "azuread", tenant_id: "contoso.com" });
    CrudModel.flushAllLocal();
    assert.equal(await RepoObjects.appUpdated("sso", before, row.id), true);
    assert.equal(fx.readEntry(repo, "sso/google.yaml", "sso")[0].provider, "entraid");
  });
});

describe("a yes or no whose default is on", () => {
  test("a webhook channel's certificate not checked : written off, a new app made from the file keeps it off", async () => {
    fx.state.tables.notification_channels.push({ id: 30, name: "hook", type: "webhook", url: "https://hook.example.com", method: "POST", verify_tls: 0, enabled: 1, description: "" });
    const desc = await RepoObjects.descriptorOf("notifications");
    await RepoObjects.activate(desc, repoOf("notifications"));
    assert.equal(fx.readEntry(repoOf("notifications"), "notifications.yaml", "notifications", "hook").verify_tls, false);
    // the same file pulled into an app without the channel (another instance, a database rebuilt)
    fx.state.tables.notification_channels = [];
    CrudModel.flushAllLocal();
    await RepoObjects.syncRepository(desc, repoOf("notifications"));
    assert.equal(Number(fx.rowNamed("notification_channels", "hook").verify_tls), 0);
  });
});

describe("an RTE that asked to join, rejected", () => {
  test("its credential a credentials repository holds : its file goes too, the next pull does not make it again", async () => {
    fx.state.tables.repositories.push({ id: 91, name: "creds", use_for_credentials: 1 });
    fx.state.tables.credentials.push({ id: 9, name: "edge-rte", credential_type: "rte", password: "enc:t", description: "", managed: 0, repository: "creds", repo_file: "credentials/edge-rte.yaml" });
    fx.writeEntry("creds", "credentials/edge-rte.yaml", "credentials", { name: "edge-rte", credential_type: "rte" });
    fx.state.tables.runners.push({ id: 55, name: "edge", type: "rte", credential: "edge-rte", pending: 1 });
    const { default: Runner } = await import("../src/models/runner.model.js");
    await Runner.reject(55);
    assert.equal(fx.rowNamed("runners", "edge"), undefined);
    assert.equal(fx.rowNamed("credentials", "edge-rte"), undefined);
    assert.equal(fx.fileExists("creds", "credentials", "edge-rte.yaml"), false);
    CrudModel.flushAllLocal();
    assert.equal((await RepoObjects.syncRepository(await RepoObjects.descriptorOf("credentials"), "creds")).created, 0);
  });

  test("its credential kept when another runner signs in with it", async () => {
    fx.state.tables.credentials.push({ id: 9, name: "shared-rte", credential_type: "rte", password: "enc:t", description: "", managed: 0 });
    fx.state.tables.runners.push({ id: 55, name: "asks", type: "builder", credential: "shared-rte", pending: 1 }, { id: 56, name: "works", type: "rte", credential: "shared-rte", pending: 0 });
    const { default: Runner } = await import("../src/models/runner.model.js");
    await Runner.reject(55);
    assert.equal(fx.rowNamed("runners", "asks"), undefined);
    assert.ok(fx.rowNamed("credentials", "shared-rte"));
  });
});

describe("a file leaves out what the model would choose for a new object of the app", () => {
  test("a second SSO provider of a type, its file without enable : not used for sign-in, the one in use stays", async () => {
    fx.state.tables.oauth2_providers.push({ id: 61, name: "current", provider: "oidc", issuer: "https://idp", client_id: "id", client_secret: "enc:s", enable: 1, managed: 0 });
    process.env.SSO_SECRET = "s";
    fx.writeEntry(repoOf("sso"), "sso/new.yaml", "sso", { name: "new", provider: "oidc", issuer: "https://idp2", client_id: "id2", client_secret: "${SSO_SECRET}" });
    const desc = await RepoObjects.descriptorOf("sso");
    await RepoObjects.syncRepository(desc, repoOf("sso"));
    CrudModel.flushAllLocal();
    const second = await RepoObjects.syncRepository(desc, repoOf("sso"));
    assert.equal(second.updated, 0, JSON.stringify(second));
    assert.equal(Number(fx.rowNamed("oauth2_providers", "new").enable || 0), 0);
    assert.equal(Number(fx.rowNamed("oauth2_providers", "current").enable), 1, "the provider people sign in with stays the one");
  });

  test("the first runner of a type, its file without is_default : not the default, the next pull changes nothing", async () => {
    fx.state.tables.repositories.push({ id: 90, name: "run-repo", use_for_runners: 1 });
    process.env.RTE_TOKEN_A = "t";
    fx.writeEntry("run-repo", "runners/a.yaml", "runners", { name: "a", type: "rte", uri: "https://a:8000", token: "${RTE_TOKEN_A}" });
    const desc = await RepoObjects.descriptorOf("runners");
    await RepoObjects.syncRepository(desc, "run-repo");
    assert.equal(Number(fx.rowNamed("runners", "a").is_default || 0), 0);
    CrudModel.flushAllLocal();
    assert.equal((await RepoObjects.syncRepository(desc, "run-repo")).updated, 0);
  });
});

describe("a runner's file with an address its model keeps otherwise : the next pull changes nothing", () => {
  test("its address with a slash at its end", async () => {
    fx.state.tables.repositories.push({ id: 90, name: "run-repo", use_for_runners: 1 });
    process.env.RTE_TOKEN_A = "t";
    fx.writeEntry("run-repo", "runners/a.yaml", "runners", { name: "a", type: "rte", uri: "https://a:8000/", token: "${RTE_TOKEN_A}" });
    const desc = await RepoObjects.descriptorOf("runners");
    await RepoObjects.syncRepository(desc, "run-repo");
    assert.equal(fx.rowNamed("runners", "a").uri, "https://a:8000");
    CrudModel.flushAllLocal();
    assert.equal((await RepoObjects.syncRepository(desc, "run-repo")).unchanged, 1);
  });

  test("its own address beside a credential that gives one : the credential's, said", async () => {
    fx.state.tables.repositories.push({ id: 90, name: "run-repo", use_for_runners: 1 });
    fx.state.tables.credentials.push({ id: 8, name: "rte-login", credential_type: "rte", url: "https://cred:8000", password: "enc:t" });
    fx.writeEntry("run-repo", "runners/a.yaml", "runners", { name: "a", type: "rte", rte_mode: "inbound", uri: "https://own:8000", credential: "rte-login" });
    const desc = await RepoObjects.descriptorOf("runners");
    const first = await RepoObjects.syncRepository(desc, "run-repo");
    assert.equal(first.created, 1, JSON.stringify(first));
    assert.match(first.notes.join("\n"), /uri not used: its credential 'rte-login' gives its address/);
    CrudModel.flushAllLocal();
    const second = await RepoObjects.syncRepository(desc, "run-repo");
    assert.equal(second.updated, 0, JSON.stringify(second));
    assert.equal(second.unchanged, 1);
  });
});

describe("a change in the app that changes other objects of the type too", () => {
  test("a runner made the default : the former default's file says so too", async () => {
    fx.state.tables.repositories.push({ id: 90, name: "run-repo", use_for_runners: 1 });
    const runner = (name, isDefault) => ({ name, type: "rte", uri: `https://${name}:8000`, token: "enc:t", is_default: isDefault, enabled: 1, description: "", repository: "run-repo", repo_file: `runners/${name}.yaml` });
    fx.state.tables.runners.push({ id: 51, ...runner("a", 1) }, { id: 52, ...runner("b", 0) });
    fx.writeEntry("run-repo", "runners/a.yaml", "runners", { name: "a", type: "rte", uri: "https://a:8000", is_default: true, enabled: true });
    fx.writeEntry("run-repo", "runners/b.yaml", "runners", { name: "b", type: "rte", uri: "https://b:8000", enabled: true });
    const { default: controller } = await import("../src/controllers/v2/runner.controller.js");
    fx.state.calls.length = 0;
    const r = await asAdmin(controller.update, { body: { is_default: 1 }, params: { id: "52" } });
    assert.ok(r.status < 300, JSON.stringify(r.data));
    // the repository's claim taken once, before the save, both files written under it
    assert.deepEqual(fx.state.calls.filter((c) => /run-repo/.test(c)), ["claim:run-repo", "release:run-repo"]);
    assert.equal(fx.readEntry("run-repo", "runners/b.yaml", "runners")[0].is_default, true);
    assert.equal(fx.readEntry("run-repo", "runners/a.yaml", "runners")[0].is_default, undefined, "a is no longer the default");
    // and the next pull changes nothing : the user's choice stays
    CrudModel.flushAllLocal();
    assert.equal((await RepoObjects.syncRepository(await RepoObjects.descriptorOf("runners"), "run-repo")).updated, 0);
    assert.equal(fx.rowNamed("runners", "b").is_default, 1);
  });

  test("a mail channel made the active one : the former active one's file says so too", async () => {
    const channel = (id, name, active) => ({ id, name, type: "mail", credential: "smtp-login", from_address: "af@example.com", enabled: 1, is_active: active, description: "", repository: repoOf("notifications"), repo_file: `notifications/${name}.yaml` });
    fx.state.tables.notification_channels.push(channel(71, "a", 1), channel(72, "b", 0));
    fx.writeEntry(repoOf("notifications"), "notifications/a.yaml", "notifications", { name: "a", type: "mail", credential: "smtp-login", from_address: "af@example.com", enabled: true, is_active: true });
    fx.writeEntry(repoOf("notifications"), "notifications/b.yaml", "notifications", { name: "b", type: "mail", credential: "smtp-login", from_address: "af@example.com", enabled: true });
    const { default: controller } = await import("../src/controllers/v2/notificationChannel.controller.js");
    const r = await asAdmin(controller.update, { body: { is_active: 1 }, params: { id: "72" } });
    assert.ok(r.status < 300, JSON.stringify(r.data));
    assert.equal(fx.readEntry(repoOf("notifications"), "notifications/b.yaml", "notifications")[0].is_active, true);
    assert.equal(fx.readEntry(repoOf("notifications"), "notifications/a.yaml", "notifications")[0].is_active, undefined, "a is no longer the active one");
    // and the next pull changes nothing : the user's choice stays
    CrudModel.flushAllLocal();
    assert.equal((await RepoObjects.syncRepository(await RepoObjects.descriptorOf("notifications"), repoOf("notifications"))).updated, 0);
    assert.equal(Number(fx.rowNamed("notification_channels", "b").is_active), 1);
  });

  test("an SSO provider enabled : the other provider of its type turned off in its file too", async () => {
    const provider = (id, name, enable) => ({ id, name, provider: "oidc", issuer: "https://idp", client_id: "id", client_secret: "enc:s", enable, managed: 0, repository: repoOf("sso"), repo_file: `sso/${name}.yaml` });
    fx.state.tables.oauth2_providers.push(provider(61, "one", 1), provider(62, "two", 0));
    fx.writeEntry(repoOf("sso"), "sso/one.yaml", "sso", { name: "one", provider: "oidc", issuer: "https://idp", client_id: "id", enable: true });
    fx.writeEntry(repoOf("sso"), "sso/two.yaml", "sso", { name: "two", provider: "oidc", issuer: "https://idp", client_id: "id", enable: false });
    const { default: controller } = await import("../src/controllers/v2/oauth2.controller.js");
    const r = await asAdmin(controller.update, { body: { provider: "oidc", enable: 1 }, params: { id: "62" } });
    assert.ok(r.status < 300, JSON.stringify(r.data));
    assert.equal(fx.readEntry(repoOf("sso"), "sso/two.yaml", "sso")[0].enable, true);
    assert.equal(fx.readEntry(repoOf("sso"), "sso/one.yaml", "sso")[0].enable, undefined, "one is turned off : no longer used for sign-in");
  });
});

// an SSO provider of its own type by its name : b an Entra ID one (entraid in its file, azuread
// stored), the others OpenID Connect
const SSO_OF = (name, entra = "entraid") =>
  name === "b"
    ? { name, provider: entra, issuer: "https://idp", tenant_id: "contoso.com", client_id: "id" }
    : { name, provider: "oidc", issuer: "https://idp", client_id: "id" };

describe("a flag one object at most has, that two files give", () => {
  // the object holding it in the app, the other one ; each file says it : the pull applies it from
  // neither, said, and the next pull changes nothing (it flipped on every pull before)
  const CLASHES = [
    {
      what: "the default runner of a type",
      key: "runners",
      folder: "runners",
      table: "runners",
      field: "is_default",
      row: (id, name, on) => ({ id, name, type: "rte", uri: `https://${name}:8000`, token: "enc:t", is_default: on, enabled: 1, description: "" }),
      file: (name) => ({ name, type: "rte", uri: `https://${name}:8000`, enabled: true, is_default: true }),
    },
    {
      what: "the active mail channel",
      key: "notifications",
      folder: "notifications",
      table: "notification_channels",
      field: "is_active",
      row: (id, name, on) => ({ id, name, type: "mail", credential: "smtp-login", from_address: "af@example.com", enabled: 1, is_active: on, description: "" }),
      file: (name) => ({ name, type: "mail", credential: "smtp-login", from_address: "af@example.com", enabled: true, is_active: true }),
    },
    {
      what: "the provider of a type used for sign-in",
      key: "sso",
      folder: "sso",
      table: "oauth2_providers",
      field: "enable",
      row: (id, name, on) => ({ id, name, provider: "oidc", issuer: "https://idp", client_id: "id", client_secret: "enc:s", enable: on, managed: 0 }),
      file: (name) => ({ name, provider: "oidc", issuer: "https://idp", client_id: "id", enable: true }),
    },
    {
      // one of all the providers, whatever their type (the model turns it off on every other one)
      what: "the provider the login page skips to",
      key: "sso",
      folder: "sso",
      table: "oauth2_providers",
      field: "auto_login",
      row: (id, name, on) => ({ ...SSO_OF(name, "azuread"), id, client_secret: "enc:s", enable: 0, auto_login: on, managed: 0 }),
      file: (name) => ({ ...SSO_OF(name), enable: false, auto_login: true }),
    },
  ];

  test.each(CLASHES)("$what : the one holding it keeps it, the pull says why, the next one changes nothing", async (c) => {
    const repo = repoOf(c.key);
    const linked = (row) => ({ ...row, repository: repo, repo_file: `${c.folder}/${row.name}.yaml` });
    fx.state.tables[c.table].push(linked(c.row(51, "a", 1)), linked(c.row(52, "b", 0)));
    fx.writeEntry(repo, `${c.folder}/a.yaml`, c.key, c.file("a"));
    // b's file edited in git to take the flag, a's left as it is
    fx.writeEntry(repo, `${c.folder}/b.yaml`, c.key, c.file("b"));
    const desc = await RepoObjects.descriptorOf(c.key);
    const first = await RepoObjects.syncRepository(desc, repo);
    assert.match(first.notes.join("\n"), new RegExp(`${c.field} not applied: ${c.folder}/a.yaml#a, ${c.folder}/b.yaml#b each say it`));
    assert.equal(Number(fx.rowNamed(c.table, "a")[c.field]), 1);
    assert.equal(Number(fx.rowNamed(c.table, "b")[c.field] || 0), 0);
    CrudModel.flushAllLocal();
    const second = await RepoObjects.syncRepository(desc, repo);
    assert.equal(second.updated, 0, JSON.stringify(second));
    assert.equal(Number(fx.rowNamed(c.table, "a")[c.field]), 1);
  });

  test.each(CLASHES)("$what : the one holding it whose file takes it off while two others take it keeps it, said ; never none", async (c) => {
    const repo = repoOf(c.key);
    const linked = (row) => ({ ...row, repository: repo, repo_file: `${c.folder}/${row.name}.yaml` });
    fx.state.tables[c.table].push(linked(c.row(51, "a", 1)), linked(c.row(52, "b", 0)), linked(c.row(53, "c", 0)));
    fx.writeEntry(repo, `${c.folder}/a.yaml`, c.key, { ...c.file("a"), [c.field]: false });
    fx.writeEntry(repo, `${c.folder}/b.yaml`, c.key, c.file("b"));
    fx.writeEntry(repo, `${c.folder}/c.yaml`, c.key, c.file("c"));
    const desc = await RepoObjects.descriptorOf(c.key);
    const first = await RepoObjects.syncRepository(desc, repo);
    assert.match(first.notes.join("\n"), new RegExp(`${c.field} not applied: ${c.folder}/b.yaml#b, ${c.folder}/c.yaml#c each say it.*\\(${c.folder}/a.yaml#a keeps it until then\\)`));
    assert.deepEqual(["a", "b", "c"].map((n) => Number(fx.rowNamed(c.table, n)[c.field] || 0)), [1, 0, 0]);
    // c's file fixed : b alone says it, a's file takes it off, both applied
    fx.writeEntry(repo, `${c.folder}/c.yaml`, c.key, { ...c.file("c"), [c.field]: false });
    CrudModel.flushAllLocal();
    const second = await RepoObjects.syncRepository(desc, repo);
    assert.deepEqual(second.notes, []);
    assert.deepEqual(["a", "b", "c"].map((n) => Number(fx.rowNamed(c.table, n)[c.field] || 0)), [0, 1, 0]);
  });

  test("two new runner files of a type, both the default : neither made the default, both made", async () => {
    fx.state.tables.repositories.push({ id: 90, name: "run-repo", use_for_runners: 1 });
    process.env.RTE_TOKEN_A = "t";
    for (const name of ["a", "b"]) fx.writeEntry("run-repo", `runners/${name}.yaml`, "runners", { name, type: "rte", uri: `https://${name}:8000`, token: "${RTE_TOKEN_A}", is_default: true });
    const desc = await RepoObjects.descriptorOf("runners");
    assert.equal((await RepoObjects.syncRepository(desc, "run-repo")).created, 2);
    assert.equal(Number(fx.rowNamed("runners", "a").is_default || 0) + Number(fx.rowNamed("runners", "b").is_default || 0), 0);
    CrudModel.flushAllLocal();
    assert.equal((await RepoObjects.syncRepository(desc, "run-repo")).updated, 0);
  });

  test("two runner files, the default of different types : both applied", async () => {
    fx.state.tables.repositories.push({ id: 90, name: "run-repo", use_for_runners: 1 });
    process.env.RTE_TOKEN_A = "t";
    fx.writeEntry("run-repo", "runners/a.yaml", "runners", { name: "a", type: "rte", uri: "https://a:8000", token: "${RTE_TOKEN_A}", is_default: true });
    fx.writeEntry("run-repo", "runners/b.yaml", "runners", { name: "b", type: "semaphore", uri: "https://b", token: "${RTE_TOKEN_A}", is_default: true });
    const summary = await RepoObjects.syncRepository(await RepoObjects.descriptorOf("runners"), "run-repo");
    assert.deepEqual(summary.notes, []);
    assert.equal(Number(fx.rowNamed("runners", "a").is_default), 1);
  });
});
