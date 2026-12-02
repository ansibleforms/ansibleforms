// A repository reading one of its folders as its root (#1634, its `path`) : the objects it holds
// read from that folder only, and written there - the other folders of its checkout never read :
//   one folder      dev/ and prod/ each giving a credential of one name : the repository reading
//                   prod/ reads prod's alone, never refused as a name given twice
//   its files       linked to their path in the folder (credentials.yaml, not prod/credentials.yaml)
//   app to git      a new object, an edit, go into the folder ; the other one is never touched
//   path changed    read again from the new folder as a tree cloned again : the object taken over
//                   from it, git winning ; one the new folder does not give unlinked, kept
//   folder missing  a checkout without the folder : refused, said, never read as an empty one - its
//                   objects stay as they were, linked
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

const fx = await import("./fixtures/repoObjects.mjs");
const { default: RepoObjects } = await import("../src/lib/repoObjects/index.js");
const { default: CrudModel } = await import("../src/models/crud.model.js");
const credentials = await RepoObjects.descriptorOf("credentials");

// ─── helpers ───────────────────────────────────────────────────────────────────
const repoRow = (id, name, flags = {}) => ({ id, name, uri: "https://git/casc.git", ...flags });
// the controller's credential : its user differs per instance
const controller = (user) => ({ name: "controller", credential_type: "userpass", user, password: "${CONTROLLER_PW}" });

beforeEach(() => {
  process.env.CONTROLLER_PW = "s3cret";
  fx.reset({ repositories: [repoRow(1, "casc", { use_for_credentials: 1 })] });
  CrudModel.flushAllLocal();
  // one branch, two instances : each folder gives the credential of one name
  fx.writeEntry("casc", "dev/credentials.yaml", "credentials", controller("bot-dev"));
  fx.writeEntry("casc", "prod/credentials.yaml", "credentials", controller("bot-prod"));
});

// ─── one folder read ───────────────────────────────────────────────────────────
describe("a repository reading one of its folders as its root", () => {
  test("read whole, the two folders give the credential twice : refused", async () => {
    const summary = await RepoObjects.syncRepository(credentials, "casc");
    assert.equal(summary.created, 0);
    assert.equal(fx.rowNamed("credentials", "controller"), undefined);
  });

  test("reading prod/ : prod's credential alone, linked to its file in the folder", async () => {
    fx.repo.setPath("casc", "prod");
    const summary = await RepoObjects.syncRepository(credentials, "casc");
    assert.equal(summary.created, 1);
    assert.deepEqual(summary.refused, []);
    const row = fx.rowNamed("credentials", "controller");
    assert.equal(row.user, "bot-prod");
    assert.equal(row.repository, "casc");
    assert.equal(row.repo_file, "credentials.yaml");
  });

  test("a new object of the app and an edit go into the folder, the other one never touched", async () => {
    fx.repo.setPath("casc", "prod");
    await RepoObjects.syncRepository(credentials, "casc");
    const devBefore = fx.textOf("casc", "dev/credentials.yaml");
    // a new one : the folder's file holding the key
    fx.state.tables.credentials.push({ id: 50, name: "extra", credential_type: "userpass", user: "me", password: "enc:pw" });
    assert.equal((await RepoObjects.appCreated("credentials", 50)).file, "credentials.yaml");
    assert.deepEqual(fx.readEntry("casc", "prod/credentials.yaml", "credentials").map((e) => e.name), ["controller", "extra"]);
    // an edit : its entry there
    const before = { ...fx.rowNamed("credentials", "controller") };
    fx.rowNamed("credentials", "controller").user = "robot";
    await RepoObjects.appUpdated("credentials", before, before.id);
    assert.equal(fx.readEntry("casc", "prod/credentials.yaml", "credentials", "controller").user, "robot");
    // dev/ as it was, and nothing at the checkout's root
    assert.equal(fx.textOf("casc", "dev/credentials.yaml"), devBefore);
    assert.equal(fx.exists("casc", "credentials.yaml"), false);
  });

  test("a new object with no file of the key in the folder : <key>.yaml in the folder", async () => {
    fx.repo.setPath("casc", "prod");
    fx.removeFile("casc", "prod", "credentials.yaml");
    fx.writeFile("casc", "prod", "readme.yaml", { note: "nothing of the credentials" });
    fx.state.tables.credentials.push({ id: 51, name: "new", credential_type: "userpass", user: "me", password: "enc:pw" });
    assert.equal((await RepoObjects.appCreated("credentials", 51)).file, "credentials.yaml");
    assert.equal(fx.exists("casc", "prod/credentials.yaml"), true);
    assert.equal(fx.exists("casc", "credentials.yaml"), false);
  });
});

// ─── the folder changed ────────────────────────────────────────────────────────
describe("its folder changed", () => {
  test("read again from the new one as a tree cloned again : git wins on the name", async () => {
    fx.repo.setPath("casc", "prod");
    await RepoObjects.syncRepository(credentials, "casc");
    fx.repo.setPath("casc", "dev");
    await RepoObjects.afterGit("casc", fx.rowNamed("repositories", "casc"), { activate: false, reset: true });
    const row = fx.rowNamed("credentials", "controller");
    assert.equal(row.user, "bot-dev");
    assert.equal(row.repository, "casc");
  });

  test("an object the new folder does not give : unlinked and kept in the app, never deleted", async () => {
    fx.writeEntry("casc", "prod/only.yaml", "credentials", { ...controller("bot-x"), name: "prod-only" });
    fx.repo.setPath("casc", "prod");
    await RepoObjects.syncRepository(credentials, "casc");
    assert.equal(fx.rowNamed("credentials", "prod-only").repository, "casc");
    fx.repo.setPath("casc", "dev");
    await RepoObjects.afterGit("casc", fx.rowNamed("repositories", "casc"), { activate: false, reset: true });
    const kept = fx.rowNamed("credentials", "prod-only");
    assert.ok(kept, "kept in the app");
    assert.equal(kept.repository ?? null, null);
  });
});

// ─── the folder missing ────────────────────────────────────────────────────────
describe("its folder not in the branch", () => {
  test("refused, said, its objects left as they were : never read as an empty repository", async () => {
    fx.repo.setPath("casc", "prod");
    await RepoObjects.syncRepository(credentials, "casc");
    fx.repo.setPath("casc", "qa");
    await assert.rejects(RepoObjects.afterGit("casc", fx.rowNamed("repositories", "casc")), /reads its folder 'qa', which is not in the branch/);
    const row = fx.rowNamed("credentials", "controller");
    assert.equal(row.repository, "casc");
    assert.equal(row.user, "bot-prod");
  });
});
