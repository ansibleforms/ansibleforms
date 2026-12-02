// The repository model and the folder a repository reads as its root (#1634, its `path`) :
//   saved         checked and normalised as it is stored ; refused when it is no folder inside the
//                 repository ; sent empty, cleared (the whole repository again)
//   kept          every read of the record keeps it in memory (Repo.folderOf follows at once)
//   pull          a pull whose branch lacks the folder fails, said on the repository, and its
//                 objects are never read (never as an empty repository) ; a clone and a push too
//   changed       read again from the new folder, as a tree cloned again ; refused while the
//                 repository has changes not pushed yet (they are in the folder it leaves)
import { test, describe, beforeEach, afterAll, vi } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// the repository : one holding the credentials, its record as the table has it
let row = {};
const updates = [];
vi.mock("../src/models/crud.model.js", () => {
  class CrudModel {
    static async findByName() {
      return { ...row };
    }
    static async findAll() {
      return [{ ...row }];
    }
    static async assertNotManaged() {}
    static async update(_model, data) {
      updates.push({ ...data });
      row = { ...row, ...data };
      return true;
    }
    static getCache() {
      return null;
    }
  }
  return { default: CrudModel };
});

// the statements : the claim always taken, the rest recorded
const queries = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, vars) => {
      queries.push({ sql, vars });
      if (/SELECT name, path FROM/.test(sql)) return [{ name: row.name, path: row.path }];
      if (/^SELECT/.test(sql)) return [{ ...row }];
      return { affectedRows: 1 };
    },
  },
}));

// what the repository's git asks of the objects : recorded
const asked = [];
vi.mock("../src/lib/repoObjects/index.js", () => ({
  default: {
    afterGit: async (name, repo, opts) => {
      asked.push(["afterGit", name, opts]);
      return "";
    },
    afterUsageChange: async () => ({}),
    assertUsageAllowed: async () => {},
    asHolding: async (name, run) => run(),
  },
}));
vi.mock("../src/lib/configKeys.js", () => ({ deprecationLines: async () => "", CONFIG_KEYS: [] }));
vi.mock("../src/models/form.model.js", () => ({ default: { duplicateLines: async () => "" } }));

const { default: Repo } = await import("../src/models/repo.model.js");
const { default: Repository } = await import("../src/models/repository.model.js");

// the repositories folder of the tests (tests/__mocks__/app.config.js), a repository of its own
const NAME = `af-pathmodel-${process.pid}`;
const checkout = path.join("/tmp/test-repos", NAME);

/**
 * The last state the repository was given (its status, its pull output) : the statement that
 * wrote it.
 *
 * Returns:
 *   object: { output, status }.
 */
function lastState() {
  const q = [...queries].reverse().find((x) => /set pull_output = \?, pulled_at = NOW\(\), status = \?/.test(x.sql));
  return q ? { output: q.vars[0], status: q.vars[1] } : {};
}

beforeEach(() => {
  fs.rmSync(checkout, { recursive: true, force: true });
  fs.mkdirSync(path.join(checkout, "dev"), { recursive: true });
  fs.mkdirSync(path.join(checkout, "prod"), { recursive: true });
  row = { id: 7, name: NAME, uri: "https://git/casc.git", branch: "main", status: "success", enabled: 1, use_for_credentials: 1, path: "prod" };
  Repo.setPaths([]);
  updates.length = 0;
  queries.length = 0;
  asked.length = 0;
});
afterAll(() => fs.rmSync(checkout, { recursive: true, force: true }));

describe("its folder, saved", () => {
  test("normalised as it is stored, and kept in memory at once", async () => {
    await Repository.update({ path: " dev/ " }, NAME);
    assert.equal(updates[0].path, "dev");
    assert.equal(Repo.folderOf(NAME), path.join(checkout, "dev"));
  });

  test("no folder inside the repository : refused, nothing saved", async () => {
    for (const bad of ["/etc", "../x", "a//b", ".git"]) {
      await assert.rejects(() => Repository.update({ path: bad }, NAME), { name: "BadRequestError" }, bad);
    }
    assert.deepEqual(updates, []);
  });

  test("sent empty : cleared, the whole repository read again", async () => {
    await Repository.update({ path: "" }, NAME);
    assert.equal(updates[0].path, null);
    assert.equal(Repo.folderOf(NAME), checkout);
  });

  test("a read of the record keeps its folder in memory", async () => {
    await Repository.findByName(NAME);
    assert.equal(Repo.pathOf(NAME), "prod");
    row.path = "dev";
    await Repository.refreshPaths();
    assert.equal(Repo.pathOf(NAME), "dev");
  });
});

describe("what the app reads from it, and writes to it", () => {
  test("its forms, playbooks, inventories and workflows : from its folder, never another", async () => {
    Repo.setPath(NAME, "prod");
    fs.mkdirSync(path.join(checkout, "prod", "forms"), { recursive: true });
    fs.mkdirSync(path.join(checkout, "dev", "forms"), { recursive: true });
    const prod = path.join(checkout, "prod");
    assert.deepEqual(await Repository.getFormsFolders(), [{ name: NAME, path: path.join(prod, "forms"), dedicated: true }]);
    assert.equal(Repository.formsFolderOf(NAME), path.join(prod, "forms"));
    assert.equal(await Repository.getAnsiblePath(), prod);
    assert.deepEqual((await Repository.getInventoryRoots()).slice(1), [{ repository: NAME, root: prod }]);
    assert.deepEqual((await Repository.getWorkflowsRoots()).slice(1), [{ repository: NAME, root: prod }]);
  });
});

describe("a pull", () => {
  test("its folder in the branch : read from it", async () => {
    await Repository.pull(NAME);
    assert.equal(lastState().status, "success");
    assert.deepEqual(asked, [["afterGit", NAME, undefined]]);
  });

  test("its folder not in the branch : failed, said on the repository, its objects never read", async () => {
    fs.rmSync(path.join(checkout, "prod"), { recursive: true });
    await assert.rejects(() => Repository.pull(NAME), /reads its folder 'prod', which is not in the branch/);
    assert.equal(lastState().status, "failed");
    assert.match(lastState().output, /reads its folder 'prod'/);
    assert.deepEqual(asked, []);
  });

  test("a clone over the checkout, and a push : refused the same way", async () => {
    fs.rmSync(path.join(checkout, "prod"), { recursive: true });
    await Repository.clone(NAME);
    assert.equal(lastState().status, "failed");
    await assert.rejects(() => Repository.sync(NAME, "admin"), /reads its folder 'prod'/);
    assert.deepEqual(asked, []);
  });
});

describe("its folder changed", () => {
  test("read again from the new one, as a tree cloned again", async () => {
    await Repository.update({ path: "dev" }, NAME);
    assert.deepEqual(asked, [["afterGit", NAME, { activate: false, reset: true }]]);
    assert.equal(lastState().status, "success");
  });

  test("to a folder not in the branch : saved, its pull failed and said, its objects not read", async () => {
    await Repository.update({ path: "qa" }, NAME);
    assert.equal(updates[0].path, "qa");
    assert.equal(lastState().status, "failed");
    assert.match(lastState().output, /reads its folder 'qa'/);
    assert.deepEqual(asked, []);
  });

  test("the same folder sent again : nothing read again", async () => {
    await Repository.update({ path: "prod/" }, NAME);
    assert.deepEqual(asked, []);
  });

  test("turned off : saved, read once it is pulled again", async () => {
    row.enabled = 0;
    await Repository.update({ path: "dev" }, NAME);
    assert.deepEqual(asked, []);
  });

  test("the new folder with changes not pushed yet : saved, not read, said on the repository", async () => {
    fs.mkdirSync(path.join(checkout, ".git"));
    const hasChanges = Repo.hasChanges;
    // the changes are in dev/ : the folder it reads once saved
    Repo.hasChanges = async (name) => Repo.pathOf(name) === "dev";
    try {
      await Repository.update({ path: "dev" }, NAME);
      assert.equal(updates[0].path, "dev");
      assert.deepEqual(asked, []);
      const said = queries.find((q) => /set pull_output = \?, pulled_at = NOW\(\), pull_status = 'failed'/.test(q.sql));
      assert.match(said.vars[0], /^Not read from its folder 'dev': .*changes not pushed yet/);
    } finally {
      Repo.hasChanges = hasChanges;
    }
  });

  test("refused while it has changes not pushed yet", async () => {
    fs.mkdirSync(path.join(checkout, ".git"));
    const hasChanges = Repo.hasChanges;
    Repo.hasChanges = async () => true;
    try {
      await assert.rejects(() => Repository.update({ path: "dev" }, NAME), /has changes not pushed yet: push or reset it before changing its folder/);
      assert.deepEqual(updates, []);
    } finally {
      Repo.hasChanges = hasChanges;
    }
  });
});
