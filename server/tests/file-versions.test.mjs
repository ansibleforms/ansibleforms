// The earlier versions of a designer file (its Restore) : in a repository its git history and a
// version's text from a commit, in a local folder the snapshots its saves keep ; and a runtime
// environment's entry in an earlier version of its file. A real git repository in a temp folder.
import { test, describe, beforeAll, afterAll, vi } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST = process.env.DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.DB_PORT || "3306";
process.env.DB_USER = process.env.DB_USER || "test";
process.env.DB_PASSWORD = process.env.DB_PASSWORD || "test";

// the repositories and the backups in a temp folder : git runs only in the repositories folder
// (the app's config is the tests' mock, tests/__mocks__/app.config.js, set here)
const { default: appConfig } = await import("./__mocks__/app.config.js");
const base = fs.mkdtempSync(path.join(os.tmpdir(), "af-versions-"));
appConfig.repoPath = path.join(base, "repos");
appConfig.formsBackupPath = path.join(base, "backups");

/**
 * Runs git in the test repository, as a person committing would.
 *
 * Args:
 *   args (string[]): git's arguments.
 *
 * Returns:
 *   string: its output.
 */
const git = (...args) =>
  execFileSync("git", ["-c", "user.name=Tester", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd: path.join(base, "repos/production"),
    encoding: "utf8",
  });

describe("the earlier versions of a designer file", () => {
  let ProjectFiles;
  let Versions;
  beforeAll(async () => {
    // the local inventories, and the production repository (an inventory) with a history
    fs.mkdirSync(path.join(base, "local/staging"), { recursive: true });
    fs.writeFileSync(path.join(base, "local/staging/inventory.yaml"), "all: {}\n");
    fs.mkdirSync(path.join(base, "repos/production"), { recursive: true });
    git("init", "-q");
    fs.writeFileSync(path.join(base, "repos/production/hosts.yaml"), "one: 1\n");
    git("add", "-A");
    git("commit", "-q", "-m", "first hosts");
    fs.writeFileSync(path.join(base, "repos/production/hosts.yaml"), "one: 1\ntwo: 2\n");
    git("commit", "-q", "-am", "second host");
    // renamed : its history followed
    git("mv", "hosts.yaml", "inventory.yaml");
    git("commit", "-q", "-m", "renamed");
    const { default: Repository } = await import("../src/models/repository.model.js");
    const { default: Repo } = await import("../src/models/repo.model.js");
    Repository.getInventoryRoots = async () => [
      { repository: null, root: path.join(base, "local") },
      { repository: "production", root: path.join(base, "repos/production") },
    ];
    Repository.claimForWrite = async () => undefined;
    Repository.getFormsFolders = async () => [];
    Repo.hasChanges = vi.fn(async () => false);
    ({ default: ProjectFiles } = await import("../src/models/projectFiles.model.js"));
    Versions = await import("../src/lib/fileVersions.js");
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

  test("a save or a delete with the hash it was read with : refused once the file changed meanwhile", async () => {
    fs.writeFileSync(path.join(base, "local/staging/hashed.yaml"), "all: {}\n");
    const read = await ProjectFiles.read("inventories", "staging/hashed.yaml");
    assert.match(read.hash, /^[0-9a-f]{64}$/);
    // changed by another tab : the hash read no longer matches
    fs.writeFileSync(path.join(base, "local/staging/hashed.yaml"), "all: { hosts: {} }\n");
    await assert.rejects(ProjectFiles.write("inventories", "staging/hashed.yaml", "all: {}\n", false, read.hash), /changed meanwhile/);
    await assert.rejects(ProjectFiles.remove("inventories", "staging/hashed.yaml", read.hash), /changed meanwhile/);
    // read again : saved, the answer giving the new hash ; no hash (an older client) : not checked
    const again = await ProjectFiles.read("inventories", "staging/hashed.yaml");
    const saved = await ProjectFiles.write("inventories", "staging/hashed.yaml", "all: {}\n", false, again.hash);
    assert.equal(saved.hash, (await ProjectFiles.read("inventories", "staging/hashed.yaml")).hash);
    await ProjectFiles.write("inventories", "staging/hashed.yaml", "all: {}\n");
    // a new file : '' as its hash, refused once one is there
    await assert.rejects(ProjectFiles.write("inventories", "staging/hashed.yaml", "x: 1\n", false, ""), /changed meanwhile/);
  });
  test("in a repository : its git history, newest first, its renames followed", async () => {
    const out = await ProjectFiles.versions("inventories", "production/inventory.yaml");
    assert.equal(out.source, "git");
    assert.equal(out.repository, "production");
    assert.deepEqual(out.versions.map((v) => v.subject), ["renamed", "second host", "first hosts"]);
    assert.equal(out.versions[0].author, "Tester");
    assert.match(out.versions[0].id, /^[0-9a-f]{40}$/);
    // the text saved now is the newest commit's (and the one before it : a rename keeps it)
    assert.deepEqual(out.versions.map((v) => v.current), [true, true, false]);
  });

  test("a version's text from its commit, before the rename too", async () => {
    const { versions } = await ProjectFiles.versions("inventories", "production/inventory.yaml");
    const oldest = await ProjectFiles.version("inventories", "production/inventory.yaml", versions[2].id);
    assert.equal(oldest.content, "one: 1\n");
    assert.equal(oldest.path, "production/inventory.yaml");
  });

  test("a version id that is no commit, or no commit of the file, is refused", async () => {
    const rel = "production/inventory.yaml";
    await assert.rejects(ProjectFiles.version("inventories", rel, "HEAD"), /not a commit id/);
    await assert.rejects(ProjectFiles.version("inventories", rel, "--output=/tmp/x"), /not a commit id/);
    await assert.rejects(ProjectFiles.version("inventories", rel, "0".repeat(40)), /has no version/);
    // a commit of the repository the file's history does not list : not read
    fs.writeFileSync(path.join(base, "repos/production/other.yaml"), "secret: 1\n");
    git("add", "other.yaml");
    git("commit", "-q", "-m", "other file");
    const other = git("rev-parse", "HEAD").trim();
    await assert.rejects(ProjectFiles.version("inventories", rel, other), /has no version/);
  });

  test("a path out of its folder, or of no file, is refused", async () => {
    await assert.rejects(ProjectFiles.versions("inventories", "production/../../etc/passwd"), /not a valid file path/);
    await assert.rejects(ProjectFiles.versions("inventories", "production/nope.yaml"), /not found/);
  });

  test("a changed file : no commit has its text", async () => {
    fs.writeFileSync(path.join(base, "repos/production/inventory.yaml"), "changed: 1\n");
    const { versions } = await ProjectFiles.versions("inventories", "production/inventory.yaml");
    assert.ok(versions.every((v) => !v.current));
  });

  test("a local file : the text each save replaces kept as a snapshot, the latest ten", async () => {
    const rel = "staging/inventory.yaml";
    assert.deepEqual((await ProjectFiles.versions("inventories", rel)).versions, [], "none before a save");
    await ProjectFiles.write("inventories", rel, "all: {}\n");
    assert.deepEqual((await ProjectFiles.versions("inventories", rel)).versions, [], "a save that changes nothing keeps none");
    for (let i = 1; i <= 12; i++) await ProjectFiles.write("inventories", rel, `v: ${i}\n`);
    const out = await ProjectFiles.versions("inventories", rel);
    assert.equal(out.source, "local");
    assert.equal(out.versions.length, Versions.SNAPSHOTS_KEPT);
    assert.equal(out.versions[0].author, null);
    assert.match(out.versions[0].date, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    // newest first : the text the last save replaced (a YAML file : saved with the document start
    // marker, ---)
    assert.equal((await ProjectFiles.version("inventories", rel, out.versions[0].id)).content, "---\nv: 11\n");
    assert.equal((await ProjectFiles.version("inventories", rel, out.versions[9].id)).content, "---\nv: 2\n");
    assert.ok(out.versions.every((v) => !v.current));
    // in a hidden folder of the backups
    assert.ok(Versions.snapshotFolder("inventories", rel).startsWith(path.join(base, "backups", ".file-snapshots", "inventories")));
  });

  test("a snapshot id that is not one is refused", async () => {
    const rel = "staging/inventory.yaml";
    await assert.rejects(ProjectFiles.version("inventories", rel, "../../x"), /not a snapshot id/);
    await assert.rejects(ProjectFiles.version("inventories", rel, "20000101000000000"), /has no snapshot/);
  });
});

describe("the earlier versions of an execution environment", () => {
  const repo = () => path.join(base, "repos/rte");
  const gitRte = (...args) =>
    execFileSync("git", ["-c", "user.name=Tester", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo(), encoding: "utf8" });
  beforeAll(async () => {
    fs.mkdirSync(path.join(repo(), "web"), { recursive: true });
    gitRte("init", "-q");
    fs.writeFileSync(path.join(repo(), "web/rte.yaml"), "runner_rte:\n  - name: old\n    python: '3.12'\n");
    gitRte("add", "-A");
    gitRte("commit", "-q", "-m", "named old");
    fs.writeFileSync(path.join(repo(), "web/rte.yaml"), "runner_rte:\n  - name: web\n    python: '3.12'\n");
    gitRte("commit", "-q", "-am", "renamed web");
    fs.writeFileSync(path.join(repo(), "web/rte.yaml"), "runner_rte:\n  - name: web\n    python: '3.13'\n");
    gitRte("commit", "-q", "-am", "python 3.13");
  });

  test("its file's history, and its entry in a version, as the editor shows it", async () => {
    const { imageVersions, imageVersion } = await import("../src/lib/eeImages.js");
    // the repositories used for them (no database here)
    const mysql = (await import("../src/models/db.model.js")).default;
    vi.spyOn(mysql, "do").mockResolvedValue([{ name: "rte" }]);
    const out = await imageVersions("web");
    assert.equal(out.file, "web/rte.yaml");
    assert.deepEqual(out.versions.map((v) => v.subject), ["python 3.13", "renamed web", "named old"]);
    const second = await imageVersion("web", out.versions[1].id);
    assert.equal(second.entry, true);
    assert.match(second.content, /^name: web\n/);
    assert.match(second.content, /python: "3.12"|python: '3.12'|python: 3.12/);
    // a version without an entry of its name : the whole file, said so
    const first = await imageVersion("web", out.versions[2].id);
    assert.equal(first.entry, false);
    assert.match(first.content, /name: old/);
  });
});
