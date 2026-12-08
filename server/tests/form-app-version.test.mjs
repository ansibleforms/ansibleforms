// A form for some versions of AnsibleForms (appVersion, issue #1609) : a version range, as npm
// writes them. A name may be defined more than once, each copy for other versions : the copy for
// the running version is loaded, a copy with a range wins over one without (the copy the versions
// before appVersion load), a copy for another version is not loaded - the designer has it as it
// is, not validated (this version cannot know what another accepts), and saves it so. Copies one
// version could load together are duplicates, as before.
import { test, describe, beforeEach, vi } from "vitest";
// the Designer's files : in the test's folders (helpers/diskContent.mjs)
vi.mock("../src/lib/contentStore.js", async () => await import("./helpers/diskContent.mjs"));
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import YAML from "yaml";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "af-form-app-version-"));
let formsRepos = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql) => {
      if (/FROM AnsibleForms\.`repositories` WHERE use_for_forms/.test(sql)) return formsRepos.map((name, i) => ({ id: i + 1, name, status: "success", head: "abc" }));
      return [];
    },
  },
}));
vi.mock("../src/models/repo.model.js", () => {
  const folderOf = (name) => path.join(ROOT, name);
  return { default: { folderOf, checkoutOf: folderOf, assertFolder: () => {}, setPath: () => {}, pathOf: () => "", isValidName: () => true }, repoFolder: folderOf };
});
vi.mock("../src/models/settings.model.js", () => ({ default: { findConfigYaml: async () => ({}), resolveConfigInDatabase: () => false } }));
vi.mock("../src/lib/logger.js", async () => await import("./__mocks__/logger.js"));
// the running version : a release candidate of 7.9.0 (it counts as 7.9.0)
vi.mock("../src/lib/version.js", () => ({ appVersion: "7.9.0-rc.12.3", majorMinor: (v) => String(v).split(".").slice(0, 2).join(".") }));

const { isolateRealConfig } = await import("./helpers/realConfig.mjs");
const appConfig = (await import("./__mocks__/app.config.js")).default;
const { default: Form } = await import("../src/models/form.model.js");
const engine = await import("../src/lib/formEngine/appVersion.js");
const { designerScope } = await import("../src/lib/designerForms.js");

const BASE = path.join(ROOT, "config.yaml");
const ROLES = [{ name: "admin", groups: ["local/admins"] }, { name: "default", groups: [] }, { name: "ops", groups: [] }];
const CATEGORIES = [{ name: "Default", icon: "bars" }];
const form = (name, description, extra = {}) => ({ name, type: "ansible", playbook: "x.yaml", description, roles: ["default"], categories: [], fields: [], ...extra });
const formsDir = () => path.join(ROOT, "forms-ops", "forms");
const writeFile = (file, text) => {
  fs.mkdirSync(formsDir(), { recursive: true });
  fs.mkdirSync(path.join(ROOT, "forms-ops", ".git"), { recursive: true });
  fs.writeFileSync(path.join(formsDir(), file), text);
};
const readFile = (file) => fs.readFileSync(path.join(formsDir(), file), "utf8");
const save = (forms) => Form.save({ forms: YAML.stringify({ categories: CATEGORIES, roles: ROLES, constants: {}, forms }) });
const placed = (f) => ({ ...f, source: "vm.yaml", repository: "forms-ops" });

// the legacy copy first (no range : what the versions before 7.9 load), the copy for 7.9 and later,
// a copy for 8.1 and later carrying a key 7.9 does not know
const LEGACY = form("Create VM", "legacy");
const CURRENT = form("Create VM", "current", { appVersion: ">=7.9 <8.1" });
const FUTURE = form("Create VM", "future", { appVersion: ">=8.1", futureOnlyKey: true });

beforeEach(() => {
  for (const name of fs.readdirSync(ROOT)) fs.rmSync(path.join(ROOT, name), { recursive: true, force: true });
  fs.writeFileSync(BASE, YAML.stringify({ categories: CATEGORIES, roles: ROLES, constants: {} }));
  appConfig.configPath = BASE;
  appConfig.formsStagingPath = path.join(ROOT, "staging");
  appConfig.useYtt = false;
  // the models that read the real config : its paths here too, never the instance's own files
  isolateRealConfig(ROOT, BASE);
  formsRepos = ["forms-ops"];
  writeFile("vm.yaml", YAML.stringify([LEGACY, CURRENT, FUTURE]));
});

describe("the range of a copy against the running version", () => {
  const F = (name, appVersion) => (appVersion === undefined ? { name } : { name, appVersion });

  test("min, max, exact, a line, between, alternatives ; a release candidate is its release", () => {
    const at = (range, version) => engine.isForVersion(F("x", range), version);
    assert.equal(at(">=7.9", "7.9.0-rc.12.3"), true);
    assert.equal(at(">=7.9", "7.8.4"), false);
    assert.equal(at("<8", "8.0.0"), false);
    assert.equal(at("7.9.x", "7.9.7"), true);
    assert.equal(at("7.9.2", "7.9.3"), false);
    assert.equal(at(">=7.5 <7.9", "7.6.0"), true);
    assert.equal(at("7.8.x || >=7.10", "7.9.1"), false);
    assert.equal(at("7.8.x || >=7.10", "7.10.0"), true);
    // no range : every version ; a version that is not one : every range
    assert.equal(at(undefined, "7.0.0"), true);
    assert.equal(at("<7", "unknown"), true);
  });

  test("per name : the copy for the version, one with a range before one without", () => {
    const forms = [F("vm"), F("vm", ">=7.9"), F("vm", "<7.9"), F("old", "<7.9"), F("bad", "nope"), F("d"), F("d")];
    assert.deepEqual(engine.copyStatuses(forms, "7.9.0"), ["replaced", "used", "otherVersion", "otherVersion", "invalid", "used", "duplicate"]);
    assert.deepEqual(engine.copyStatuses(forms, "7.8.0"), ["replaced", "otherVersion", "used", "used", "invalid", "used", "duplicate"]);
  });

  test("copies clash when one version could load both : overlapping ranges, or both without", () => {
    const forms = [F("a"), F("a", ">=7.9"), F("a", "<7.9"), F("a", "7.9.x"), F("b"), F("b")];
    assert.deepEqual(engine.clashingCopies(forms), [3, 5]);
  });
});

describe("loading", () => {
  test("the tile list and a single form : the copy for this version", async () => {
    const list = await Form.load(["default"]);
    assert.deepEqual(list.forms.filter((f) => f.name === "Create VM").map((f) => f.description), ["current"]);
    assert.deepEqual(list.warnings, []);
    const one = await Form.load(["default"], "Create VM");
    assert.equal(one.forms[0].description, "current");
    assert.deepEqual(one.errors, []);
  });

  test("the designer : every copy, the ones for other versions as they are, not validated", async () => {
    const all = await Form.load(undefined, undefined, true);
    assert.deepEqual(all.forms.filter((f) => f.name === "Create VM").map((f) => f.description), ["legacy", "current", "future"]);
    assert.equal(all.forms.find((f) => f.description === "future").futureOnlyKey, true);
    assert.deepEqual(all.errors, []);
  });

  test("a form only for other versions : not loaded at all", async () => {
    writeFile("new.yaml", YAML.stringify(form("New Report", "new", { appVersion: ">=7.10" })));
    assert.equal((await Form.load(["default"])).forms.some((f) => f.name === "New Report"), false);
    assert.deepEqual((await Form.load(["default"], "New Report")).forms, []);
  });

  test("a range that is not one : not loaded, said", async () => {
    writeFile("bad.yaml", YAML.stringify(form("Bad", "bad", { appVersion: "someday" })));
    const list = await Form.load(["default"]);
    assert.equal(list.forms.some((f) => f.name === "Bad"), false);
    assert.ok(list.errors.some((e) => /Form 'Bad': its appVersion 'someday' is not a version range/.test(e)));
  });

  test("copies for other versions are no duplicates ; copies one version loads together are", async () => {
    assert.deepEqual(await Form.duplicates(), []);
    writeFile("clash.yaml", YAML.stringify(form("Create VM", "clash", { appVersion: "7.9.x" })));
    const dups = await Form.duplicates();
    assert.equal(dups.length, 1);
    assert.match(dups[0].notice, /Form 'Create VM' is defined twice/);
  });
});

describe("saving", () => {
  test("every copy written ; the one for another version not validated, as it is", async () => {
    await save([placed(LEGACY), placed({ ...CURRENT, description: "current, edited" }), placed(FUTURE)]);
    assert.deepEqual(YAML.parse(readFile("vm.yaml")).map((f) => [f.description, f.appVersion]), [
      ["legacy", undefined],
      ["current, edited", ">=7.9 <8.1"],
      ["future", ">=8.1"],
    ]);
  });

  test("a copy for another version edited : saved, its unknown keys too", async () => {
    await save([placed(LEGACY), placed(CURRENT), placed({ ...FUTURE, description: "future, edited", anotherFutureKey: 1 })]);
    const future = YAML.parse(readFile("vm.yaml")).find((f) => f.appVersion === ">=8.1");
    assert.equal(future.description, "future, edited");
    assert.equal(future.anotherFutureKey, 1);
  });

  test("the copy for this version is still validated", async () => {
    await assert.rejects(save([placed(LEGACY), placed({ ...CURRENT, futureOnlyKey: true }), placed(FUTURE)]), /futureOnlyKey|additional/i);
  });

  test("a copy's range changed : the copy moved, not doubled", async () => {
    await save([placed(LEGACY), placed(CURRENT), placed({ ...FUTURE, appVersion: ">=9" })]);
    assert.deepEqual(YAML.parse(readFile("vm.yaml")).map((f) => f.appVersion), [undefined, ">=7.9 <8.1", ">=9"]);
  });

  test("copies one version could load together : refused", async () => {
    await assert.rejects(save([placed(LEGACY), placed(CURRENT), placed({ ...FUTURE, appVersion: ">=8" })]), /A form named 'Create VM' already exists/);
    await assert.rejects(save([placed(LEGACY), placed({ ...LEGACY, description: "again" })]), /A form named 'Create VM' already exists/);
  });

  test("a copy deleted in the designer : gone from its file", async () => {
    await save([placed(LEGACY), placed(CURRENT)]);
    assert.deepEqual(YAML.parse(readFile("vm.yaml")).map((f) => f.description), ["legacy", "current"]);
  });
});

describe("a designer limited to some forms", () => {
  test("a name is theirs only when every copy of it is", () => {
    const user = { username: "d", roles: ["default"], options: { showDesigner: true, allowFormDesign: true, designAllForms: false } };
    const forms = [form("Create VM", "legacy"), form("Create VM", "current", { appVersion: ">=7.9", roles: ["ops"] }), form("Mine", "mine")];
    const scope = designerScope(forms, user, []);
    assert.equal(scope.visible.has("Create VM"), false);
    assert.equal(scope.visible.has("Mine"), true);
  });
});
