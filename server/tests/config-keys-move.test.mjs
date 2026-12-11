// The base configuration's roles, categories and constants moved, once, into files of their own
// (models/settings.model.js moveBaseKeysToFiles, lib/configKeys.js splitBaseKey and baseKeyMoves) :
// from the CONFIG_PATH file or the database copy into ROLES_PATH/roles.yaml,
// CATEGORIES_PATH/categories.yaml and CONSTANTS_PATH/constants.yaml, their comments kept, after a restore point ; the configuration
// composed afterwards the same ; left as they are on a ytt template, a read only file, a folder
// with files of them already or a repository holding them ; nothing done a second time.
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
  return { ...mock, default: { ...mock.default, info: record, notice: record, warning: record } };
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

// a base configuration of before : a header, the categories (the Default one the schema wants
// among them) and the constants with their comments, the roles between them
const BASE_TEXT = `# AnsibleForms configuration

# the categories of the forms
categories:
  # the one every form without a category is in
  - name: Default # required
    icon: bars
  - {name: Network, icon: wifi}
# who may do what
roles:
  - name: admin
    groups:
      - local/admins
  - name: default
    groups: []
# values the forms share
constants:
  env: prod # the environment
  ports: [80, 443]
`;

let BASE;
let before;
beforeEach(() => {
  said.length = 0;
  keys.resetKeyReadsForTests();
  Settings.resetMoveNoticesForTests();
  delete process.env.ENABLE_CONFIG_IN_DATABASE;
  // no repository holds the categories or the constants
  fx.reset({ repositories: [{ id: 1, name: "access", use_for_roles: 0 }], settings: [{ id: 1, config_yaml: null, config_source: null }] });
  before = { ...appConfig, real: { ...realConfig } };
  BASE = path.join(tmp("af-config-"), "config.yaml");
  fs.writeFileSync(BASE, BASE_TEXT);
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

/**
 * The configuration as it is served now : the base read where it is served, the files of the
 * categories and the constants laid over it.
 *
 * Returns:
 *   Promise<object>: the configuration, parsed.
 */
const composed = async () => YAML.parse(await Settings.getActiveConfig());

const rolesFile = () => path.join(appConfig.rolesPath, "roles.yaml");
const categoriesFile = () => path.join(appConfig.categoriesPath, "categories.yaml");
const constantsFile = () => path.join(appConfig.constantsPath, "constants.yaml");
const backups = () => fs.readdirSync(realConfig.formsBackupPath).filter((f) => /\.bak\.\d{17}$/.test(f));

// ===========================================================================
// THE TESTS
// ===========================================================================

describe("the base's key split into a file of its own", () => {
  test("the value as the base writes it, its comments with it ; the header and the other keys stay", () => {
    const { base, file, value } = keys.splitBaseKey(BASE_TEXT, "categories");
    assert.equal(file, "---\n# the categories of the forms\ncontroller_categories:\n  # the one every form without a category is in\n  - name: Default # required\n    icon: bars\n  - {name: Network, icon: wifi}\n");
    assert.deepEqual(value, [{ name: "Default", icon: "bars" }, { name: "Network", icon: "wifi" }]);
    assert.match(base, /^# AnsibleForms configuration\n/);
    assert.match(base, /# who may do what\nroles:\n/);
    assert.match(base, /# values the forms share\nconstants:\n {2}env: prod # the environment\n/);
    assert.doesNotMatch(base, /categories|Network/);
  });

  test("none to move : no such key, or one without an entry", () => {
    assert.equal(keys.splitBaseKey("roles: []\n", "categories"), null);
    assert.equal(keys.splitBaseKey("categories: []\nconstants: {}\n", "constants"), null);
  });

  test("an alias of another key naming an anchor in the value : refused, never a base that reads otherwise", () => {
    const text = "constants:\n  admins: &admins local/admins\nroles:\n  - name: admin\n    groups: [*admins]\n";
    assert.throws(() => keys.splitBaseKey(text, "constants"), /would no longer read as it does/);
  });
});

describe("moved from the CONFIG_PATH file", () => {
  test("each to its file under its controller_ key, the base without them, a restore point first ; served the same", async () => {
    const served = await composed();
    const moved = await Settings.moveBaseKeysToFiles();
    assert.deepEqual(moved, [
      { key: "roles", path: rolesFile() },
      { key: "categories", path: categoriesFile() },
      { key: "constants", path: constantsFile() },
    ]);
    // the files, their comments kept
    assert.equal(read(rolesFile()), "---\n# who may do what\ncontroller_roles:\n  - name: admin\n    groups:\n      - local/admins\n  - name: default\n    groups: []\n");
    assert.equal(read(categoriesFile()), keys.splitBaseKey(BASE_TEXT, "categories").file);
    assert.equal(read(constantsFile()), "---\n# values the forms share\ncontroller_constants:\n  env: prod # the environment\n  ports: [80, 443]\n");
    // the base : nothing left in it, its header kept as a comment
    assert.equal(read(BASE), "{}\n\n# AnsibleForms configuration\n");
    // the restore point : the file as it was
    const points = backups();
    assert.equal(points.length, 1);
    assert.match(points[0], /^config\.file\.yaml\.bak\./);
    assert.equal(read(path.join(realConfig.formsBackupPath, points[0])), BASE_TEXT);
    // served the same, the Default category among them ; read from the local files from now on
    assert.deepEqual(await composed(), served);
    assert.deepEqual(served.categories[0], { name: "Default", icon: "bars" });
    const files = await keys.keyEntryFiles();
    assert.deepEqual([files.categories.files, files.categories.splittable], [["categories.yaml"], true]);
    assert.deepEqual(files.constants.files, ["constants.yaml"]);
    assert.ok(said.some((l) => l === `The categories of ${BASE} moved into ${categoriesFile()} (controller_categories:)`), said.join("\n"));
  });

  test("run again : nothing done, the files and the base as the first run left them", async () => {
    await Settings.moveBaseKeysToFiles();
    const texts = [read(BASE), read(rolesFile()), read(categoriesFile()), read(constantsFile())];
    assert.deepEqual(await Settings.moveBaseKeysToFiles(), []);
    assert.deepEqual([read(BASE), read(rolesFile()), read(categoriesFile()), read(constantsFile())], texts);
    assert.equal(backups().length, 1);
  });

  test("a base holding the categories only : they move, nothing said of the constants", async () => {
    fs.writeFileSync(BASE, "categories:\n  - name: Default\n    icon: bars\nroles: []\n");
    const moved = await Settings.moveBaseKeysToFiles();
    assert.deepEqual(moved.map((m) => m.key), ["categories"]);
    assert.equal(read(BASE), "roles: []\n");
    assert.equal(fs.existsSync(constantsFile()), false);
  });
});

describe("the roles moved", () => {
  test("served the same from their file, each checked ; a save of them on the Roles page goes to that file", async () => {
    const served = await composed();
    await Settings.moveBaseKeysToFiles();
    assert.deepEqual((await composed()).roles, served.roles);
    const sources = await keys.keySources();
    const roles = sources.find((s) => s.key === "roles");
    assert.deepEqual([roles.local, roles.path], [true, rolesFile()]);
  });

  test("a repository holding the roles : the base's are not moved, said", async () => {
    fx.reset({ repositories: [{ id: 1, name: "access", use_for_roles: 1 }], settings: [{ id: 1, config_yaml: null, config_source: null }] });
    fx.cloneEmpty("access");
    const moved = await Settings.moveBaseKeysToFiles();
    assert.deepEqual(moved.map((m) => m.key), ["categories", "constants"]);
    assert.match(read(BASE), /^roles:/m);
    assert.equal(fs.existsSync(rolesFile()), false);
    assert.ok(said.some((l) => /The roles of .* stay there: repository 'access' holds them/.test(l)), said.join("\n"));
  });
});

describe("moved from the database copy", () => {
  test("the base kept in the database : the files written, the copy saved without them, its restore point", async () => {
    fs.writeFileSync(BASE, "categories:\n  - name: FromTheFile\n    icon: x\n");
    fx.reset({ repositories: [], settings: [{ id: 1, config_yaml: BASE_TEXT, config_source: "database" }] });
    const served = await composed();
    const moved = await Settings.moveBaseKeysToFiles();
    assert.deepEqual(moved.map((m) => m.key), ["roles", "categories", "constants"]);
    const [row] = fx.state.tables.settings;
    assert.equal(row.config_yaml, "{}\n\n# AnsibleForms configuration\n");
    assert.equal(read(categoriesFile()), keys.splitBaseKey(BASE_TEXT, "categories").file);
    // the config file is not the base here : left as it is
    assert.equal(read(BASE), "categories:\n  - name: FromTheFile\n    icon: x\n");
    assert.match(backups()[0], /^config\.database\.yaml\.bak\./);
    assert.deepEqual(await composed(), served);
    assert.deepEqual(await Settings.moveBaseKeysToFiles(), []);
  });
});

describe("left as they are", () => {
  test("a ytt template : nothing moved, said once", async () => {
    const text = `#@ load("@ytt:data", "data")\n${BASE_TEXT}`;
    fs.writeFileSync(BASE, text);
    assert.deepEqual(await Settings.moveBaseKeysToFiles(), []);
    assert.deepEqual(await Settings.moveBaseKeysToFiles(), []);
    assert.equal(read(BASE), text);
    assert.equal(fs.existsSync(categoriesFile()), false);
    assert.equal(said.filter((l) => /it is a ytt template/.test(l)).length, 1, said.join("\n"));
  });

  test("USE_YTT on the file : nothing moved", async () => {
    realConfig.useYtt = true;
    assert.deepEqual(await Settings.moveBaseKeysToFiles(), []);
    assert.equal(read(BASE), BASE_TEXT);
  });

  test.skipIf(process.getuid?.() === 0)("a read only file : nothing moved, said", async () => {
    fs.chmodSync(BASE, 0o444);
    try {
      assert.deepEqual(await Settings.moveBaseKeysToFiles(), []);
      assert.ok(said.some((l) => /the file is read only/.test(l)), said.join("\n"));
      assert.equal(fs.existsSync(categoriesFile()), false);
    } finally {
      fs.chmodSync(BASE, 0o644);
    }
  });

  test("a folder with a file giving them already : the base's stay there, served as before ; the other key moves", async () => {
    fs.mkdirSync(appConfig.categoriesPath, { recursive: true });
    fs.writeFileSync(path.join(appConfig.categoriesPath, "teams.yaml"), "controller_categories:\n  - name: Default\n    icon: bars\n");
    const served = await composed();
    const moved = await Settings.moveBaseKeysToFiles();
    assert.deepEqual(moved.map((m) => m.key), ["roles", "constants"]);
    assert.match(read(BASE), /^categories:/m);
    assert.doesNotMatch(read(BASE), /^constants:/m);
    assert.equal(fs.existsSync(categoriesFile()), false);
    assert.ok(said.some((l) => /The categories of .* stay there: the local categories folder has files giving them already/.test(l)), said.join("\n"));
    assert.deepEqual(await composed(), served);
  });

  test("a repository holding them : the base's are not served, not moved", async () => {
    fx.reset({ repositories: [{ id: 1, name: "design", use_for_categories: 1 }], settings: [{ id: 1, config_yaml: null, config_source: null }] });
    fx.cloneEmpty("design");
    const moved = await Settings.moveBaseKeysToFiles();
    assert.deepEqual(moved.map((m) => m.key), ["roles", "constants"]);
    assert.match(read(BASE), /^categories:/m);
    assert.ok(said.some((l) => /The categories of .* stay there: repository 'design' holds them/.test(l)), said.join("\n"));
  });

  test("a file that cannot be written : the files written taken back, the base as it was", async () => {
    // the constants' folder is a file : its constants.yaml cannot be made
    fs.writeFileSync(appConfig.constantsPath, "not a folder");
    await assert.rejects(Settings.moveBaseKeysToFiles());
    assert.equal(fs.existsSync(categoriesFile()), false);
    assert.equal(read(BASE), BASE_TEXT);
    assert.deepEqual(await Settings.moveBaseKeysToFilesQuietly(), []);
  });
});

describe("a config.yaml imported into the database after the move", () => {
  test("its categories from their file : the import validated as served, not refused for want of the Default one", async () => {
    await Settings.moveBaseKeysToFiles();
    const message = await Settings.importConfig();
    assert.equal(message, "config.yaml imported successfully");
    assert.equal(fx.state.tables.settings[0].config_yaml, read(BASE));
  });
});
