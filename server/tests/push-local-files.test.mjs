// The designer's Push of a local file (models/projectFiles.model.js ProjectFiles.adopt) : a local
// workflow file moved on its own into a repository used for workflows, the local playbooks and
// vars files all moved (the repository takes the local folder's place), each at its own path ;
// refused for a repository of another usage, one not cloned, or one with a file at a path moved.
import { test, describe, beforeAll, beforeEach, afterAll, vi } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST = process.env.DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.DB_PORT || "3306";
process.env.DB_USER = process.env.DB_USER || "test";
process.env.DB_PASSWORD = process.env.DB_PASSWORD || "test";

// the vars files and the workflows : in the test's folders (helpers/diskContent.mjs), the local
// ones in their folders, a repository's in its own ; the repositories used for workflows by the
// usages below (globalThis : the mock is hoisted above them)
vi.mock("../src/lib/contentStore.js", async () => await import("./helpers/diskContent.mjs"));
vi.mock("../src/models/db.model.js", () => ({
  default: { do: async (sql) => (/use_for_workflows/.test(String(sql)) ? globalThis.afPushUsed("workflows").map((name) => ({ name })) : []) },
}));

// ===========================================================================
// THE FOLDERS : the local ones and the repositories' working trees
// ===========================================================================

const base = fs.mkdtempSync(path.join(os.tmpdir(), "af-push-local-"));
const local = (kind) => path.join(base, "local", kind);
const repo = (name) => path.join(base, "repos", name);
const write = (abs, text) => {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
};
// each repository and its usages ; cloned : its .git there
const used = { flows: ["workflows"], plays: ["playbooks"], forms: ["forms"], other: [] };
const clone = (name) => fs.mkdirSync(path.join(repo(name), ".git"), { recursive: true });

let ProjectFiles;
beforeAll(async () => {
  const appConfig = (await import("./__mocks__/app.config.js")).default;
  const ansibleConfig = (await import("../config/ansible.config.js")).default;
  appConfig.workflowsPath = local("workflows");
  appConfig.varsFilesPath = local("vars");
  await (await import("./helpers/realConfig.mjs")).setLocalFolders({ workflows: local("workflows"), vars: local("vars") });
  ansibleConfig.path = local("playbooks");
  const { default: Repository } = await import("../src/models/repository.model.js");
  const { default: Repo } = await import("../src/models/repo.model.js");
  Repo.folderOf = (name) => repo(name);
  Repo.checkoutOf = (name) => repo(name);
  Repo.hasChanges = vi.fn(async () => true);
  const of = (usage) => Object.keys(used).filter((n) => used[n].includes(usage));
  globalThis.afPushUsed = of;
  Repository.playbooksRepositories = async () => of("playbooks").map((name, i) => ({ id: i + 1, name }));
  Repository.findFormsRepositories = async () => of("forms").map((name, i) => ({ id: i + 1, name }));
  Repository.getAnsiblePath = async () => (of("playbooks").length ? repo(of("playbooks")[0]) : "");
  Repository.claimForWrite = async () => undefined;
  Repository.getFormsFolders = async () => [];
  ({ default: ProjectFiles } = await import("../src/models/projectFiles.model.js"));
});
beforeEach(() => {
  fs.rmSync(path.join(base, "local"), { recursive: true, force: true });
  fs.rmSync(path.join(base, "repos"), { recursive: true, force: true });
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

// ===========================================================================
// THE WORKFLOWS : one file moves
// ===========================================================================

describe("a local workflow file pushed", () => {
  test("moves on its own to the same path in the repository, shown under its name", async () => {
    write(path.join(local("workflows"), "team/deploy.yaml"), "job_templates: []\n");
    write(path.join(local("workflows"), "other.yaml"), "job_templates: []\n");
    clone("flows");
    const moved = await ProjectFiles.adopt("workflows", { path: "team/deploy.yaml" }, "flows");
    assert.deepEqual(moved, { repository: "flows", path: "flows/team/deploy.yaml", files: ["flows/team/deploy.yaml"] });
    assert.equal(fs.readFileSync(path.join(repo("flows"), "team/deploy.yaml"), "utf8"), "job_templates: []\n");
    assert.equal(fs.existsSync(path.join(local("workflows"), "team")), false, "the local copy and its empty folder gone");
    assert.equal(fs.existsSync(path.join(local("workflows"), "other.yaml")), true, "the other local files stay");
  });

  test("is refused for a repository of another usage, one not cloned, or a file there already", async () => {
    write(path.join(local("workflows"), "deploy.yaml"), "a: 1\n");
    await assert.rejects(ProjectFiles.adopt("workflows", { path: "deploy.yaml" }, "other"), /is no repository used for workflows/);
    await assert.rejects(ProjectFiles.adopt("workflows", { path: "deploy.yaml" }, "flows"), /is not cloned yet/);
    clone("flows");
    await assert.rejects(ProjectFiles.adopt("workflows", { path: "missing.yaml" }, "flows"), /There is no local file 'missing.yaml'/);
    await assert.rejects(ProjectFiles.adopt("workflows", { path: "../x.yaml" }, "flows"), /not a valid/);
    write(path.join(repo("flows"), "deploy.yaml"), "b: 2\n");
    await assert.rejects(ProjectFiles.adopt("workflows", { path: "deploy.yaml" }, "flows"), /has a file 'deploy.yaml' already/);
    assert.equal(fs.readFileSync(path.join(local("workflows"), "deploy.yaml"), "utf8"), "a: 1\n", "nothing moved");
  });

  test("leaves a file hidden from the user where it is", async () => {
    write(path.join(local("workflows"), "secret.yaml"), "a: 1\n");
    clone("flows");
    const skip = (abs) => abs.endsWith("secret.yaml");
    await assert.rejects(ProjectFiles.adopt("workflows", { path: "secret.yaml" }, "flows", { skip }), /There is no local file/);
  });
});

// ===========================================================================
// THE PLAYBOOKS AND THE VARS FILES : the whole local folder moves
// ===========================================================================

describe("a local playbook or vars file pushed", () => {
  test("the playbooks : every local file into the first repository used for them, hidden ones left", async () => {
    write(path.join(local("playbooks"), "site.yml"), "- hosts: all\n");
    write(path.join(local("playbooks"), "roles/web/tasks/main.yml"), "- debug: {}\n");
    write(path.join(local("playbooks"), ".hidden"), "x\n");
    clone("plays");
    const moved = await ProjectFiles.adopt("playbooks", { path: "site.yml" }, "plays");
    assert.equal(moved.path, "site.yml", "the repository is the section's root : the same path");
    assert.deepEqual(moved.files, ["roles/web/tasks/main.yml", "site.yml"]);
    assert.equal(fs.existsSync(path.join(repo("plays"), "roles/web/tasks/main.yml")), true);
    assert.equal(fs.existsSync(path.join(local("playbooks"), "site.yml")), false);
    assert.equal(fs.existsSync(path.join(local("playbooks"), ".hidden")), true, "a hidden file is not the designer's");
  });

  test("the playbooks : only into the first repository used for them", async () => {
    write(path.join(local("playbooks"), "site.yml"), "- hosts: all\n");
    clone("flows");
    await assert.rejects(ProjectFiles.adopt("playbooks", { path: "site.yml" }, "flows"), /is not the first repository used for playbooks/);
  });

  test("the vars files : into the vars folder of a forms repository", async () => {
    write(path.join(local("vars"), "dc.yaml"), "dc: 1\n");
    write(path.join(local("vars"), "team/net.yaml"), "net: 2\n");
    await assert.rejects(ProjectFiles.adopt("vars", { path: "dc.yaml" }, "flows"), /is no forms repository/);
    clone("forms");
    const moved = await ProjectFiles.adopt("vars", { path: "team/net.yaml" }, "forms");
    assert.equal(moved.path, "team/net.yaml");
    assert.deepEqual(moved.files, ["dc.yaml", "team/net.yaml"]);
    assert.equal(fs.readFileSync(path.join(repo("forms"), "vars/team/net.yaml"), "utf8"), "net: 2\n");
    assert.equal(fs.existsSync(path.join(local("vars"), "team")), false);
  });

  test("an unknown kind is refused", async () => {
    await assert.rejects(ProjectFiles.adopt("nope", { path: "x" }, "forms"), /Unknown kind of files/);
  });
});
