// The local inventories a controller packs for a runner without files of its own (RTE_FILES=transfer) :
// rendered from the database into the controller's own private folder, never read from a shared
// INVENTORY_PATH ; written only when changed, so the bundle of an unchanged folder keeps its hash.
import { test, describe, beforeAll, afterAll, vi } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";

// the store : the test's folders (helpers/diskContent.mjs), the local inventories in INVENTORY_PATH
vi.mock("../src/lib/contentStore.js", async () => await import("./helpers/diskContent.mjs"));
vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));

const base = fs.mkdtempSync(path.join(os.tmpdir(), "af-packed-inv-"));
let contentImport;
let store;

describe("the local inventories packed for a job", () => {
  beforeAll(async () => {
    await (await import("./helpers/realConfig.mjs")).setLocalFolders({ inventories: path.join(base, "local") });
    contentImport = await import("../src/lib/contentImport.js");
    store = (await import("../src/lib/contentStore.js")).default;
    const root = { repository: "", kind: "inventories" };
    await store.write(root, "staging/inventory.yaml", Buffer.from("all: {}\n"));
    await store.write(root, "staging/group_vars/all.yaml", Buffer.from("x: 1\n"));
    await store.write(root, "lab/hosts.py", Buffer.from("#!/usr/bin/env python3\n"), { mode: 0o755 });
  });
  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(contentImport.PACKED_INVENTORIES_DIR, { recursive: true, force: true });
  });

  test("rendered into the controller's own folder, readable by its user only, modes kept", async () => {
    const dir = await contentImport.packedLocalInventories();
    assert.equal(dir, contentImport.PACKED_INVENTORIES_DIR);
    assert.equal(fs.readFileSync(path.join(dir, "staging/inventory.yaml"), "utf8"), "all: {}\n");
    assert.equal(fs.readFileSync(path.join(dir, "staging/group_vars/all.yaml"), "utf8"), "x: 1\n");
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(path.join(dir, "lab/hosts.py")).mode & 0o777, 0o755, "an inventory script stays executable");
    }
  });

  test("an unchanged file is not written again (its bundle keeps its hash)", async () => {
    const file = path.join(contentImport.PACKED_INVENTORIES_DIR, "staging/inventory.yaml");
    const before = fs.statSync(file).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await contentImport.packedLocalInventories();
    assert.equal(fs.statSync(file).mtimeMs, before);
  });

  test("in the shared folder, only what the app removed goes ; a file put there by something else stays", async () => {
    const shared = path.join(base, "shared");
    fs.mkdirSync(path.join(shared, "other"), { recursive: true });
    fs.writeFileSync(path.join(shared, "other/theirs.yaml"), "x: 1\n");
    await contentImport.renderLocalFiles("inventories", { folder: shared });
    assert.ok(fs.existsSync(path.join(shared, "staging/inventory.yaml")));
    await contentImport.renderLocalFiles("inventories", { folder: shared, removed: ["staging/group_vars/all.yaml", "../escape.yaml"] });
    assert.equal(fs.existsSync(path.join(shared, "staging/group_vars")), true, "still in the database : written again");
    await store.remove({ repository: "", kind: "inventories" }, "staging/group_vars/all.yaml");
    await contentImport.renderLocalFiles("inventories", { folder: shared, removed: ["staging/group_vars/all.yaml"] });
    assert.equal(fs.existsSync(path.join(shared, "staging/group_vars")), false, "removed, its empty folder too");
    assert.ok(fs.existsSync(path.join(shared, "other/theirs.yaml")), "never deleted");
    await store.write({ repository: "", kind: "inventories" }, "staging/group_vars/all.yaml", Buffer.from("x: 1\n"));
  });

  test("what the database no longer has goes, its folder too", async () => {
    await store.remove({ repository: "", kind: "inventories" }, "lab/hosts.py");
    const dir = await contentImport.packedLocalInventories();
    assert.equal(fs.existsSync(path.join(dir, "lab")), false);
    assert.ok(fs.existsSync(path.join(dir, "staging/inventory.yaml")));
  });
});
