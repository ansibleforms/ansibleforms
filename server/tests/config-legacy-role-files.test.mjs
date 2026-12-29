// The role every user has, still named `public` (its name before 7, deprecated) where the roles
// are now : a local roles file (ROLES_PATH) renamed `default` and written back once, a
// repository's roles file served as `default` and left as it is (said to rename it there), and a
// config.yaml of before moved into its roles file as `default` (issue #1749). A new install gets
// its roles and categories in files of their own, never a config.yaml.
import { test, describe, beforeEach, afterEach, vi } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import YAML from "yaml";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

vi.mock("../src/models/db.model.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).db }));
vi.mock("../src/models/repo.model.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).repo, repoFolder: (await import("./fixtures/repoObjects.mjs")).repo.folderOf }));
vi.mock("../src/models/repository.model.js", async () => ({ default: { ...(await import("./fixtures/repoObjects.mjs")).repository, getConfigPath: async () => "", getFormsFolders: async () => [], afterUsageChange: async () => null } }));
// the lines the server log says, recorded
const said = [];
vi.mock("./__mocks__/logger.js", async (importOriginal) => {
  const mock = await importOriginal();
  const record = (m) => said.push(String(m));
  return { ...mock, default: { ...mock.default, info: record, notice: record, warning: record, deprecated: record } };
});
vi.mock("../src/lib/logger.js", async () => await import("./__mocks__/logger.js"));

// ===========================================================================
// THE SETUP
// ===========================================================================

const fx = await import("./fixtures/repoObjects.mjs");
const keys = await import("../src/lib/configKeys.js");
const { default: Settings } = await import("../src/models/settings.model.js");
const appConfig = (await import("./__mocks__/app.config.js")).default;
// the models that import it as ./../../config/app.config.js read the real one
const realConfig = (await import("../config/app.config.js")).default;

const read = (file) => fs.readFileSync(file, "utf8");
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// a roles file of before : the role every user has still named `public`, a comment on it
const LEGACY_ROLES = `---
controller_roles:
  - name: admin
    groups:
      - local/admins
  # everyone
  - name: public # the role every user has
    groups: []
`;

let BASE;
let before;
beforeEach(() => {
  said.length = 0;
  keys.resetKeyReadsForTests();
  Settings.resetMoveNoticesForTests();
  delete process.env.ENABLE_CONFIG_IN_DATABASE;
  fx.reset({ repositories: [{ id: 1, name: "access", use_for_roles: 0 }], settings: [{ id: 1, config_yaml: null, config_source: null }] });
  before = { ...appConfig, real: { ...realConfig } };
  BASE = path.join(tmp("af-config-"), "config.yaml");
  realConfig.configPath = BASE;
  appConfig.configPath = BASE;
  realConfig.formsBackupPath = tmp("af-backups-");
  realConfig.useYtt = false;
  appConfig.rolesPath = path.join(tmp("af-local-"), "roles");
  appConfig.categoriesPath = path.join(tmp("af-local-"), "categories");
  appConfig.constantsPath = path.join(tmp("af-local-"), "constants");
  appConfig.formsFolderPath = tmp("af-forms-");
});
afterEach(() => {
  for (const key of ["configPath", "rolesPath", "categoriesPath", "constantsPath", "formsFolderPath"]) appConfig[key] = before[key];
  for (const key of ["configPath", "formsBackupPath", "useYtt"]) realConfig[key] = before.real[key];
});

const rolesFile = () => path.join(appConfig.rolesPath, "roles.yaml");
const categoriesFile = () => path.join(appConfig.categoriesPath, "categories.yaml");
const writeLocalRoles = (text) => {
  fs.mkdirSync(appConfig.rolesPath, { recursive: true });
  fs.writeFileSync(rolesFile(), text);
};
// the roles served now : the base (none here) with the files laid over it
const served = async () => YAML.parse(keys.composeConfig(fs.existsSync(BASE) ? read(BASE) : "", await keys.keySources(), read)).roles;
const names = (roles) => roles.map((r) => r.name);

// ===========================================================================
// THE TESTS
// ===========================================================================

describe("a local roles file naming `public`", () => {
  test("served as `default`, the file renamed in place (its comments kept) and said once", async () => {
    writeLocalRoles(LEGACY_ROLES);
    assert.deepEqual(names(await served()), ["admin", "default"]);
    const text = read(rolesFile());
    assert.match(text, /# everyone\n {2}- name: default # the role every user has\n/);
    assert.doesNotMatch(text, /public/);
    assert.equal(said.filter((l) => /Role 'public' renamed 'default' in .*roles\.yaml/.test(l)).length, 1);
    // read again : nothing left to rename, nothing said
    said.length = 0;
    assert.deepEqual(names(await served()), ["admin", "default"]);
    assert.equal(said.filter((l) => /public/.test(l)).length, 0);
  });

  test("never renamed when the file gives `default` as well : both stay, for the check to refuse", async () => {
    writeLocalRoles(`${LEGACY_ROLES}  - name: default\n    groups: []\n`);
    await served();
    const roles = YAML.parse(read(rolesFile())).controller_roles;
    assert.deepEqual(names(roles), ["admin", "public", "default"]);
  });
});

describe("a repository's roles file naming `public`", () => {
  test("served as `default`, the file in git left as it is, a warning to rename it there", async () => {
    fx.reset({ repositories: [{ id: 1, name: "access", use_for_roles: 1 }], settings: [{ id: 1, config_yaml: null, config_source: null }] });
    const file = path.join(fx.ROOT, "access", "roles.yaml");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, LEGACY_ROLES);
    assert.deepEqual(names(await served()), ["admin", "default"]);
    assert.equal(read(file), LEGACY_ROLES);
    assert.ok(said.some((l) => /access: role 'public' of roles\.yaml is served as 'default'.*rename it there/.test(l)), said.join("\n"));
  });
});

describe("a config.yaml of before naming `public`", () => {
  test("its roles moved into their own file as `default`", async () => {
    fs.writeFileSync(BASE, "categories:\n  - name: Default\n    icon: bars\nroles:\n  - name: admin\n    groups:\n      - local/admins\n  - name: public\n    groups: []\nconstants: {}\n");
    await Settings.moveBaseKeysToFiles();
    const roles = YAML.parse(read(rolesFile())).controller_roles;
    assert.deepEqual(names(roles), ["admin", "default"]);
    assert.doesNotMatch(read(BASE), /public/);
  });
});

describe("a new install", () => {
  test("its roles and categories written in files of their own from the seed, once, never over a file there", async () => {
    const written = await keys.seedKeyFiles();
    assert.deepEqual(written, [rolesFile(), categoriesFile()]);
    assert.deepEqual(names(YAML.parse(read(rolesFile())).controller_roles), ["admin", "default"]);
    assert.deepEqual(YAML.parse(read(categoriesFile())).controller_categories.map((c) => c.name), ["Default"]);
    assert.equal(fs.existsSync(BASE), false);
    // a second time : the files are there, nothing written
    assert.deepEqual(await keys.seedKeyFiles(), []);
  });

  test("a key a repository holds is not seeded", async () => {
    fx.reset({ repositories: [{ id: 1, name: "access", use_for_roles: 1 }], settings: [{ id: 1, config_yaml: null, config_source: null }] });
    fs.mkdirSync(path.join(fx.ROOT, "access"), { recursive: true });
    assert.deepEqual(await keys.seedKeyFiles(), [categoriesFile()]);
    assert.equal(fs.existsSync(rolesFile()), false);
  });
});
