// The folder a repository reads as its root (#1634, its `path`, models/repo.model.js) :
//   the rule      relative, normalised (trimmed, no trailing slash), no leading /, no . nor .., no
//                 empty folder, no hidden one ; empty : the whole repository
//   two roots     its checkout (what git runs in) and its content root (the checkout and its path)
//   missing       a checkout without the folder is refused, never read as an empty one
//   its Push      stages that folder only, and its changes are looked for there only
//   a rename      the folder goes with the repository
//   the history   a file's versions read from the content root : its path in the repository then
import { describe, test, beforeEach, afterAll } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const { default: Repo, normalizeRepoPath, isValidRepoPath } = await import("../src/models/repo.model.js");
const { default: Cmd } = await import("./__mocks__/cmd.js");
const { gitVersions, gitVersion } = await import("../src/lib/fileVersions.js");
const { validateSeed } = await import("../src/lib/seed-schema.js");

// the repositories folder of the tests (tests/__mocks__/app.config.js repoPath) : a repository of
// this file's own in it
const REPO_PATH = "/tmp/test-repos";
const NAME = `af-path-${process.pid}`;
const checkout = path.join(REPO_PATH, NAME);

/**
 * Runs a git command in the checkout, for real : the history test's commits.
 *
 * Args:
 *   args (string[]): git's arguments.
 */
function git(args) {
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@localhost", ...args], { cwd: checkout, stdio: "pipe" });
}

/**
 * What a call of the model gives git to run (Cmd is the tests' mock) : the command lines, in order.
 *
 * Args:
 *   fn (function): the call.
 *
 * Returns:
 *   Promise<string[]>: the commands.
 */
async function commandsOf(fn) {
  const original = Cmd.executeSilentCommand;
  const commands = [];
  Cmd.executeSilentCommand = async (opts) => {
    commands.push(String(opts?.command ?? ""));
    return "";
  };
  try {
    await fn();
  } finally {
    Cmd.executeSilentCommand = original;
  }
  return commands;
}

beforeEach(() => {
  Repo.setPaths([]);
  fs.rmSync(checkout, { recursive: true, force: true });
});
afterAll(() => fs.rmSync(checkout, { recursive: true, force: true }));

// ─── the rule ──────────────────────────────────────────────────────────────────
describe("a repository's folder, checked", () => {
  test("stored trimmed, without a trailing slash ; empty for the whole repository", () => {
    assert.equal(normalizeRepoPath(" prod/ "), "prod");
    assert.equal(normalizeRepoPath("envs/prod//"), "envs/prod");
    assert.equal(normalizeRepoPath("dev_1.a-b"), "dev_1.a-b");
    for (const none of ["", "   ", "/", null, undefined]) assert.equal(normalizeRepoPath(none), "", String(none));
  });

  test("a path that is no folder inside the repository is refused, saying why", () => {
    assert.throws(() => normalizeRepoPath("/prod"), /no leading \//);
    assert.throws(() => normalizeRepoPath("a//b"), /empty folder/);
    for (const out of ["..", "../x", "a/../b", "./a", "a/."]) assert.throws(() => normalizeRepoPath(out), /no \. nor \.\./, out);
    for (const bad of [".git", "a/.hidden", "a b", "a\\b", "a..b", "x;rm"]) assert.throws(() => normalizeRepoPath(bad), /letters, digits/, bad);
    assert.throws(() => normalizeRepoPath("a".repeat(251)), /longer than 250/);
    assert.throws(() => normalizeRepoPath(42), /must be a text/);
    assert.equal(isValidRepoPath("../x"), false);
    assert.equal(isValidRepoPath("envs/prod"), true);
  });
});

// ─── the config seed ───────────────────────────────────────────────────────────
describe("a repository's folder in the config seed", () => {
  const seed = (p) => ({ repositories: { items: [{ name: "casc", uri: "https://example.com/org/forms-config.git", branch: "main", path: p }] } });

  test("a folder of it, a trailing slash or none : accepted", () => {
    for (const ok of ["prod", "envs/prod/", ""]) assert.equal(validateSeed(seed(ok)), true, ok);
  });

  test("no folder inside the repository : the seed refused", () => {
    for (const bad of ["/prod", "../x", "a//b", ".git", "a/.hidden"]) assert.throws(() => validateSeed(seed(bad)), /path must match pattern/, bad);
  });
});

// ─── two roots ─────────────────────────────────────────────────────────────────
describe("its checkout and its content root", () => {
  test("read whole : both its checkout", () => {
    assert.equal(Repo.folderOf(NAME), checkout);
    assert.equal(Repo.checkoutOf(NAME), checkout);
    assert.equal(Repo.pathOf(NAME), "");
  });

  test("reading a folder : the content root is the checkout and its path, git's the checkout", () => {
    Repo.setPath(NAME, "envs/prod/");
    assert.equal(Repo.pathOf(NAME), "envs/prod");
    assert.equal(Repo.folderOf(NAME), path.join(checkout, "envs/prod"));
    assert.equal(Repo.checkoutOf(NAME), checkout);
    // a path given by the caller (an RTE told by the controller) wins over the one kept
    assert.equal(Repo.folderOf(NAME, "dev"), path.join(checkout, "dev"));
    assert.equal(Repo.folderOf(NAME, ""), checkout);
  });

  test("the paths of every repository at once : one no longer listed is forgotten", () => {
    Repo.setPath(NAME, "prod");
    Repo.setPaths([{ name: "other", path: "dev" }]);
    assert.equal(Repo.folderOf(NAME), checkout);
    assert.equal(Repo.pathOf("other"), "dev");
  });

  test("a stored path that is not valid (a row written by hand) : the whole checkout, never outside it", () => {
    Repo.setPath(NAME, "../../etc");
    assert.equal(Repo.folderOf(NAME), checkout);
    assert.throws(() => Repo.folderOf(NAME, "../x"), /no \. nor \.\./);
  });
});

// ─── missing ───────────────────────────────────────────────────────────────────
describe("its folder not in its checkout", () => {
  test("refused, naming the folder : never read as an empty repository", () => {
    fs.mkdirSync(path.join(checkout, "dev"), { recursive: true });
    Repo.setPath(NAME, "prod");
    assert.throws(() => Repo.assertFolder(NAME), /reads its folder 'prod', which is not in the branch it pulled: nothing was read/);
    // a file of that name is no folder
    fs.writeFileSync(path.join(checkout, "prod"), "x");
    assert.throws(() => Repo.assertFolder(NAME), /not in the branch/);
  });

  test("there, read whole, or not cloned yet : passes", () => {
    Repo.setPath(NAME, "prod");
    Repo.assertFolder(NAME);
    fs.mkdirSync(path.join(checkout, "prod"), { recursive: true });
    Repo.assertFolder(NAME);
    Repo.setPath(NAME, "");
    Repo.assertFolder(NAME);
  });
});

// ─── its Push ──────────────────────────────────────────────────────────────────
describe("its Push and its changes", () => {
  test("reading a folder : only that folder is staged, and looked at for changes", async () => {
    Repo.setPath(NAME, "envs/prod");
    const pushed = await commandsOf(() => Repo.sync(NAME, "sync"));
    assert.ok(pushed.includes("git add -A -- envs/prod"), pushed.join("\n"));
    assert.ok(!pushed.includes("git add -A"));
    const looked = await commandsOf(() => Repo.hasChanges(NAME));
    assert.equal(looked[0], "git status --porcelain -- envs/prod");
  });

  test("read whole : everything, as before", async () => {
    const pushed = await commandsOf(() => Repo.sync(NAME, "sync"));
    assert.ok(pushed.includes("git add -A"), pushed.join("\n"));
    const looked = await commandsOf(() => Repo.hasChanges(NAME));
    assert.equal(looked[0], "git status --porcelain");
  });
});

// ─── a rename ──────────────────────────────────────────────────────────────────
describe("a repository renamed", () => {
  test("its folder goes with it", () => {
    fs.mkdirSync(path.join(checkout, "prod"), { recursive: true });
    Repo.setPath(NAME, "prod");
    const to = `${NAME}-renamed`;
    try {
      assert.equal(Repo.rename(NAME, to), true);
      assert.equal(Repo.folderOf(to), path.join(REPO_PATH, to, "prod"));
    } finally {
      fs.rmSync(path.join(REPO_PATH, to), { recursive: true, force: true });
    }
  });
});

// ─── the history ───────────────────────────────────────────────────────────────
describe("a file's history, read from the content root", () => {
  test("its versions, each with its path in the repository then, and their text", async () => {
    fs.mkdirSync(path.join(checkout, "prod"), { recursive: true });
    fs.mkdirSync(path.join(checkout, "dev"), { recursive: true });
    git(["init", "-q"]);
    fs.writeFileSync(path.join(checkout, "prod", "site.yaml"), "v: 1\n");
    fs.writeFileSync(path.join(checkout, "dev", "site.yaml"), "v: dev\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "first"]);
    fs.writeFileSync(path.join(checkout, "prod", "site.yaml"), "v: 2\n");
    git(["commit", "-q", "-am", "second"]);
    Repo.setPath(NAME, "prod");
    const versions = await gitVersions(Repo.folderOf(NAME), "site.yaml");
    assert.deepEqual(versions.map((v) => v.subject), ["second", "first"]);
    // the first one : prod's text then, never dev's
    const text = await gitVersion(Repo.folderOf(NAME), "site.yaml", versions[1].id);
    assert.equal(text, "v: 1\n");
  });
});
