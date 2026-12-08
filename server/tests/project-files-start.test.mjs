// The start of a designer file saved (ProjectFiles.write, PUT /api/v2/files/:kind/file) : a YAML
// file (.yml, .yaml) the save changes starts with the document start marker (---), given it when it
// has none ; a file the save does not change, a ytt template, a file of another kind (.ini, .py)
// and a new file (POST) are written as sent. The answer gives the text written.
import { test, describe, beforeAll, afterAll, vi } from "vitest";
// the local inventories : in the test's folder (helpers/diskContent.mjs) ; no repository
vi.mock("../src/lib/contentStore.js", async () => await import("./helpers/diskContent.mjs"));
vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST = process.env.DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.DB_PORT || "3306";
process.env.DB_USER = process.env.DB_USER || "test";
process.env.DB_PASSWORD = process.env.DB_PASSWORD || "test";

// the local inventories and the backups in a temp folder (the app's config is the tests' mock,
// tests/__mocks__/app.config.js, set here)
const { default: appConfig } = await import("./__mocks__/app.config.js");
const base = fs.mkdtempSync(path.join(os.tmpdir(), "af-start-"));
appConfig.repoPath = path.join(base, "repos");
appConfig.formsBackupPath = path.join(base, "backups");

// ===========================================================================
// HELPERS
// ===========================================================================

/**
 * A file of the local inventory, as it is on disk.
 *
 * Args:
 *   rel (string): its path in the inventories folder.
 *
 * Returns:
 *   string: its text.
 */
const read = (rel) => fs.readFileSync(path.join(base, "local", rel), "utf8");

/**
 * Puts a file in the local inventory, as git or a person would.
 *
 * Args:
 *   rel (string): its path in the inventories folder.
 *   text (string): its text.
 */
const put = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(base, "local", rel)), { recursive: true });
  fs.writeFileSync(path.join(base, "local", rel), text);
};

// ===========================================================================
// TESTS
// ===========================================================================

describe("a designer file saved : its document start marker", () => {
  let ProjectFiles;
  beforeAll(async () => {
    fs.mkdirSync(path.join(base, "local/staging"), { recursive: true });
    const { default: Repository } = await import("../src/models/repository.model.js");
    await (await import("./helpers/realConfig.mjs")).setLocalFolders({ inventories: path.join(base, "local") });
    Repository.claimForWrite = async () => undefined;
    Repository.getFormsFolders = async () => [];
    ({ default: ProjectFiles } = await import("../src/models/projectFiles.model.js"));
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

  test("a YAML file without it, changed : saved with it, the text written given back", async () => {
    put("staging/group_vars/all.yml", "# ours\nhttp_port: 80\n");
    const out = await ProjectFiles.write("inventories", "staging/group_vars/all.yml", "# ours\nhttp_port: 8080\n");
    assert.equal(read("staging/group_vars/all.yml"), "---\n# ours\nhttp_port: 8080\n");
    assert.equal(out.content, "---\n# ours\nhttp_port: 8080\n");
    // .yaml as well, its CRLF line ends kept
    put("staging/inventory.yaml", "all:\r\n  hosts: {}\r\n");
    await ProjectFiles.write("inventories", "staging/inventory.yaml", "all:\r\n  hosts:\r\n    web: {}\r\n");
    assert.equal(read("staging/inventory.yaml"), "---\r\nall:\r\n  hosts:\r\n    web: {}\r\n");
  });

  test("a YAML file with it : byte for byte apart from the edit, never a second one", async () => {
    put("staging/group_vars/web.yaml", "---\n# the web tier\nport: 80   # http\n");
    const out = await ProjectFiles.write("inventories", "staging/group_vars/web.yaml", "---\n# the web tier\nport: 443   # http\n");
    assert.equal(read("staging/group_vars/web.yaml"), "---\n# the web tier\nport: 443   # http\n");
    assert.equal(out.content, "---\n# the web tier\nport: 443   # http\n");
  });

  test("a YAML file saved as it is : written as it is, never given the marker", async () => {
    put("staging/group_vars/db.yaml", "port: 5432\n");
    const out = await ProjectFiles.write("inventories", "staging/group_vars/db.yaml", "port: 5432\n");
    assert.equal(read("staging/group_vars/db.yaml"), "port: 5432\n");
    assert.equal(out.content, "port: 5432\n");
  });

  test("a file that is not YAML by its name (.ini, .py, none) and a ytt template : written as sent", async () => {
    put("staging/hosts.ini", "[web]\nweb1\n");
    await ProjectFiles.write("inventories", "staging/hosts.ini", "[web]\nweb1\nweb2\n");
    assert.equal(read("staging/hosts.ini"), "[web]\nweb1\nweb2\n");
    put("staging/inventory.py", "print('{}')\n");
    await ProjectFiles.write("inventories", "staging/inventory.py", "print('{ }')\n");
    assert.equal(read("staging/inventory.py"), "print('{ }')\n");
    put("staging/hosts", "web1\n");
    await ProjectFiles.write("inventories", "staging/hosts", "web1\nweb2\n");
    assert.equal(read("staging/hosts"), "web1\nweb2\n");
    const template = '#@ load("@ytt:data", "data")\nport: #@ data.values.port\n';
    put("staging/group_vars/ytt.yaml", "port: 1\n");
    const out = await ProjectFiles.write("inventories", "staging/group_vars/ytt.yaml", template);
    assert.equal(read("staging/group_vars/ytt.yaml"), template);
    assert.equal(out.content, template);
  });

  test("a new file (POST) : written as sent, the designer gives it its start", async () => {
    await ProjectFiles.write("inventories", "staging/group_vars/new.yaml", "a: 1\n", true);
    assert.equal(read("staging/group_vars/new.yaml"), "a: 1\n");
  });
});
