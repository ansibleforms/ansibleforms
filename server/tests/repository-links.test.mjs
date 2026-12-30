// The links of a repository, made by whoever pushes to it : the designer's files and forms are never
// read nor written through one that leads out of the repository, or into its .git folder.
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import YAML from "yaml";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "af-repository-links-"));
let formsRepos = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql) => {
      if (/FROM AnsibleForms\.`repositories` WHERE use_for_forms/.test(sql)) return formsRepos.map((name, i) => ({ id: i + 1, name, status: "success", head: "abc" }));
      // the repository's claim for a write : taken
      if (/^\s*UPDATE/.test(sql)) return { affectedRows: 1 };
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

const { isolateRealConfig } = await import("./helpers/realConfig.mjs");
const appConfig = (await import("./__mocks__/app.config.js")).default;
const { default: Form } = await import("../src/models/form.model.js");
const { default: ProjectFiles } = await import("../src/models/projectFiles.model.js");
const { isRepositoryFile } = await import("../src/lib/repoObjects/yamlFile.js");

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

const DEPLOY = form("Deploy", "first");

beforeEach(() => {
  for (const name of fs.readdirSync(ROOT)) fs.rmSync(path.join(ROOT, name), { recursive: true, force: true });
  fs.writeFileSync(BASE, YAML.stringify({ categories: CATEGORIES, roles: ROLES, constants: {} }));
  appConfig.configPath = BASE;
  appConfig.formsStagingPath = path.join(ROOT, "staging");
  appConfig.useYtt = false;
  // the models that read the real config : its paths here too, never the instance's own files
  isolateRealConfig(ROOT, BASE);
  formsRepos = ["forms-ops"];
  writeFile("vm.yaml", YAML.stringify(DEPLOY));
});


const repo = () => path.join(ROOT, "forms-ops");
const outside = () => path.join(ROOT, "outside");
const link = (to, at) => fs.symlinkSync(to, path.join(repo(), at));
beforeEach(() => {
  fs.mkdirSync(outside());
  fs.writeFileSync(path.join(repo(), ".git", "config"), "[core]\n");
  appConfig.repoPath = ROOT;
});

describe("a path of a repository, its links followed", () => {
  test("stays in it, and out of .git", () => {
    fs.mkdirSync(path.join(repo(), "real"));
    link("real", "in");
    link(".git", "git");
    link(".git/hooks/new", "hook");
    link(outside(), "out");
    link(path.join(outside(), "new"), "nowhere");
    const all = { "a.yml": true, "real/sub/a.yml": true, "in/a.yml": true, ".git/config": false, "git/config": false, git: false, hook: false, "out/a": false, nowhere: false };
    for (const [rel, expected] of Object.entries(all)) assert.equal(isRepositoryFile(repo(), path.join(repo(), rel)), expected, rel);
  });

  test("a repository reached through the operator's own link is one", () => {
    const at = path.join(ROOT, "linked");
    fs.symlinkSync(repo(), at);
    assert.equal(isRepositoryFile(at, path.join(at, "a.yml")), true);
    assert.equal(isRepositoryFile(at, path.join(at, ".git/config")), false);
  });
});

describe("the vars files of the designer", () => {
  const refused = (p) => assert.rejects(p, /not a valid file path/);

  test("a plain vars folder is read and written, through a link inside the repository too", async () => {
    fs.mkdirSync(path.join(repo(), "shared"));
    link("shared", "vars");
    await ProjectFiles.write("vars", "a.yml", "a: 1\n");
    assert.match((await ProjectFiles.read("vars", "a.yml")).content, /a: 1/);
    assert.deepEqual((await ProjectFiles.list("vars")).files.map((f) => f.path), ["a.yml"]);
  });

  test("a vars folder that is a link to .git : not listed, read nor written", async () => {
    link(".git", "vars");
    assert.deepEqual((await ProjectFiles.list("vars")).files, []);
    await refused(ProjectFiles.read("vars", "config"));
    await refused(ProjectFiles.write("vars", "config", "x"));
    await refused(ProjectFiles.remove("vars", "config"));
    assert.equal(fs.readFileSync(path.join(repo(), ".git", "config"), "utf8"), "[core]\n");
  });

  test("a vars folder, or a file, that is a link out of the repository", async () => {
    link(outside(), "vars");
    await refused(ProjectFiles.write("vars", "a.yml", "x"));
    fs.rmSync(path.join(repo(), "vars"));
    fs.mkdirSync(path.join(repo(), "vars"));
    link(path.join(outside(), "new.yml"), "vars/a.yml");
    await refused(ProjectFiles.write("vars", "a.yml", "x"));
    assert.deepEqual(fs.readdirSync(outside()), []);
  });
});

describe("local files moved into the repository", () => {
  test("never through a link that leads out of it : refused, the local files kept", async () => {
    const local = path.join(ROOT, "local-vars");
    fs.mkdirSync(local);
    fs.writeFileSync(path.join(local, "a.yml"), "a: 1\n");
    appConfig.varsFilesPath = local;
    link(outside(), "vars");
    await assert.rejects(ProjectFiles.adopt("vars", { path: "a.yml" }, "forms-ops"), /leads out of repository 'forms-ops'/);
    assert.deepEqual(fs.readdirSync(outside()), []);
    assert.equal(fs.existsSync(path.join(local, "a.yml")), true);
    fs.rmSync(path.join(repo(), "vars"));
    await ProjectFiles.adopt("vars", { path: "a.yml" }, "forms-ops");
    assert.equal(fs.existsSync(path.join(repo(), "vars", "a.yml")), true);
  });
});

describe("a form saved through a link", () => {
  const evil = (source) => ({ ...form("Other", "x"), source, repository: "forms-ops" });

  test("out of the repository, or into .git : refused, nothing written", async () => {
    link(path.join(outside(), "new.yaml"), "forms/x.yaml");
    link("../.git", "forms/sub");
    await assert.rejects(save([placed(DEPLOY), evil("x.yaml")]), /leads out of repository 'forms-ops'/);
    await assert.rejects(save([placed(DEPLOY), evil("sub/x.yaml")]), /leads out of repository 'forms-ops'/);
    assert.deepEqual(fs.readdirSync(outside()), []);
    assert.deepEqual(fs.readdirSync(path.join(repo(), ".git")), ["config"]);
  });

  test("a form shared by such a link stays as it is while others are saved, and is not removed", async () => {
    const shared = form("Shared", "one");
    fs.writeFileSync(path.join(outside(), "s.yaml"), YAML.stringify(shared));
    link(outside(), "forms/shared");
    const sent = { ...shared, source: "shared/s.yaml", repository: "forms-ops" };
    await save([placed({ ...DEPLOY, description: "edited" }), sent]);
    assert.match(readFile("vm.yaml"), /edited/);
    await assert.rejects(save([placed(DEPLOY), { ...sent, description: "two" }]), /leads out of repository/);
    await save([placed(DEPLOY)]);
    assert.deepEqual(YAML.parse(fs.readFileSync(path.join(outside(), "s.yaml"), "utf8")), shared);
  });
});
