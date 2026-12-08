// The files of the categories, the constants and the execution environments read and written whole
// (lib/keyedFiles.js) : the Designer's YAML tab of these sections is the file as it is on disk, and
// its save writes the text as sent, byte for byte, once it is checked ; a text that changes the
// file starts with the document start marker (---), given it when it has none.
import { test, describe, beforeEach, afterEach, vi } from "vitest";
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

vi.mock("../src/models/db.model.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).db }));
vi.mock("../src/models/repo.model.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).repo, repoFolder: (await import("./fixtures/repoObjects.mjs")).repo.folderOf }));
vi.mock("../src/models/repository.model.js", async () => ({ default: { ...(await import("./fixtures/repoObjects.mjs")).repository, getConfigPath: async () => "", getFormsFolders: async () => [], afterUsageChange: async () => null } }));
vi.mock("../src/lib/logger.js", async () => await import("./__mocks__/logger.js"));

const fx = await import("./fixtures/repoObjects.mjs");
const keyed = await import("../src/lib/keyedFiles.js");
const keys = await import("../src/lib/configKeys.js");
const { forgetScans } = await import("../src/lib/repoObjects/repoFiles.js");
const appConfig = (await import("./__mocks__/app.config.js")).default;
const { isolateRealConfig } = await import("./helpers/realConfig.mjs");
const realConfig = (await import("../config/app.config.js")).default;
// the local sections : folders of the test's own (helpers/diskContent.mjs)
const LOCAL = fs.mkdtempSync(path.join(os.tmpdir(), "af-keyed-local-"));

const write = (repo, file, text) => {
  fs.mkdirSync(path.dirname(path.join(fx.ROOT, repo, file)), { recursive: true });
  fs.writeFileSync(path.join(fx.ROOT, repo, file), text);
};
const read = (repo, file) => fs.readFileSync(path.join(fx.ROOT, repo, file), "utf8");

// a categories file with comments everywhere, and the Default category the base schema wants
const CATEGORIES = "# the menu\ncontroller_categories:\n  # the one every form falls back to\n  - name: Default\n    icon: bars\n\n  - name: Ops # the ops team\n    icon: server\n";
const CONSTANTS = "controller_constants:\n  # where the backups go\n  backup_host: nas01\n";
const RTE = "# our images\nrunner_rte:\n  # vmware\n  - name: rte-vmware\n    python: \"3.14\"\n";

beforeEach(() => {
  keys.resetKeyReadsForTests();
  fx.reset({
    repositories: [
      { id: 1, name: "design", use_for_categories: 1, use_for_constants: 1 },
      { id: 2, name: "images", use_for_rte: 1 },
      { id: 3, name: "more", use_for_rte: 1 },
    ],
    settings: [{ id: 1, config_yaml: null, config_source: null }],
  });
  fx.cloneEmpty("design");
  fx.cloneEmpty("images");
  fx.cloneEmpty("more");
  forgetScans();
  isolateRealConfig(LOCAL, path.join(LOCAL, "config.yaml"));
});

describe("the categories and the constants", () => {
  test("read as on disk, with the hash its save sends back", async () => {
    write("design", "categories.yaml", CATEGORIES);
    const got = await keyed.readKeyedFile({ usage: "categories", repository: "design", file: "categories.yaml" });
    assert.equal(got.text, CATEGORIES);
    assert.equal(got.hash, keyed.hashOf(CATEGORIES));
    assert.equal(got.file, "categories.yaml");
  });

  test("saved byte for byte : a comment added is kept, the rest of the file (its ---) as it was", async () => {
    const marked = `---\n${CATEGORIES}`;
    write("design", "categories.yaml", marked);
    const next = marked.replace("  - name: Ops", "  # added in the designer\n  - name: Ops");
    const saved = await keyed.writeKeyedFile({ usage: "categories", repository: "design", file: "categories.yaml" }, next, keyed.hashOf(marked));
    assert.equal(read("design", "categories.yaml"), next);
    assert.equal(saved.text, next);
    assert.equal(saved.hash, keyed.hashOf(next));
    // read again : the same text, served over the base
    assert.equal((await keyed.readKeyedFile({ usage: "categories", repository: "design", file: "categories.yaml" })).text, next);
  });

  test("a file without the document start marker : saved changed, it starts with ---, the text and hash written given back", async () => {
    write("design", "categories.yaml", CATEGORIES);
    const where = { usage: "categories", repository: "design", file: "categories.yaml" };
    const next = CATEGORIES.replace("  - name: Ops", "  # added in the designer\n  - name: Ops");
    const saved = await keyed.writeKeyedFile(where, next, keyed.hashOf(CATEGORIES));
    assert.equal(read("design", "categories.yaml"), `---\n${next}`);
    assert.equal(saved.text, `---\n${next}`);
    assert.equal(saved.hash, keyed.hashOf(`---\n${next}`));
    // the next save sends that hash back : not seen as changed meanwhile
    const again = `---\n${next}`.replace("icon: server", "icon: gears");
    assert.equal((await keyed.writeKeyedFile(where, again, saved.hash)).text, again);
  });

  test("a text the same as the file's : written as it is, never given the marker", async () => {
    write("design", "categories.yaml", CATEGORIES);
    const saved = await keyed.writeKeyedFile({ usage: "categories", repository: "design", file: "categories.yaml" }, CATEGORIES, keyed.hashOf(CATEGORIES));
    assert.equal(read("design", "categories.yaml"), CATEGORIES);
    assert.equal(saved.text, CATEGORIES);
  });

  test("a file changed since it was read : refused, nothing written", async () => {
    write("design", "constants.yaml", CONSTANTS);
    const stale = keyed.hashOf("controller_constants: {}\n");
    await assert.rejects(keyed.writeKeyedFile({ usage: "constants", repository: "design", file: "constants.yaml" }, CONSTANTS + "  x: 1\n", stale), { status: 409, message: /changed meanwhile/ });
    assert.equal(read("design", "constants.yaml"), CONSTANTS);
  });

  test("an unknown top key, a broken YAML (its line and column), a category the schema refuses", async () => {
    write("design", "categories.yaml", CATEGORIES);
    const where = { usage: "categories", repository: "design", file: "categories.yaml" };
    const hash = keyed.hashOf(CATEGORIES);
    await assert.rejects(keyed.writeKeyedFile(where, CATEGORIES + "controller_constants: {}\n", hash), { status: 400, message: /Unknown top key 'controller_constants'/ });
    await assert.rejects(keyed.writeKeyedFile(where, "controller_categories:\n  - name: [Default\n", hash), { status: 400, message: /Not valid YAML at line \d+, column \d+/ });
    // no Default category any more : the base schema refuses it
    await assert.rejects(keyed.writeKeyedFile(where, "controller_categories:\n  - name: Ops\n    icon: bars\n", hash), { status: 400 });
    // an unknown field of a category
    await assert.rejects(keyed.writeKeyedFile(where, "controller_categories:\n  - name: Default\n    icon: bars\n  - name: Ops\n    icon: bars\n    colour: red\n", hash), { status: 400 });
    assert.equal(read("design", "categories.yaml"), CATEGORIES);
  });

  test("a name another file gives : refused ; a new file made when the hash is '' and it is not there", async () => {
    write("design", "categories.yaml", CATEGORIES);
    const where = { usage: "categories", repository: "design", file: "teams/net.yaml" };
    await assert.rejects(keyed.writeKeyedFile(where, "controller_categories:\n  - name: Ops\n    icon: bars\n", ""), { status: 400, message: /'Ops' is given twice/ });
    const text = "# network\ncontroller_categories:\n  - name: Network\n    icon: network-wired\n";
    await keyed.writeKeyedFile(where, text, "");
    // a new file : it starts with the document start marker
    assert.equal(read("design", "teams/net.yaml"), `---\n${text}`);
    // a file there already that does not give them : never written over
    write("design", "other.yaml", "something: else\n");
    await assert.rejects(keyed.writeKeyedFile({ ...where, file: "other.yaml" }, text, ""), { status: 400, message: /does not give the categories/ });
  });

  test("an empty text removes the file, the entries left still checked", async () => {
    write("design", "categories.yaml", CATEGORIES);
    write("design", "teams/net.yaml", "controller_categories:\n  - name: Network\n    icon: bars\n");
    forgetScans();
    // the Default category would go with it : refused
    await assert.rejects(keyed.writeKeyedFile({ usage: "categories", repository: "design", file: "categories.yaml" }, "", keyed.hashOf(CATEGORIES)), { status: 400 });
    const net = read("design", "teams/net.yaml");
    const out = await keyed.writeKeyedFile({ usage: "categories", repository: "design", file: "teams/net.yaml" }, "", keyed.hashOf(net));
    assert.equal(out.removed, true);
    assert.equal(fs.existsSync(path.join(fx.ROOT, "design", "teams")), false, "its folder, left empty, goes with it");
  });

  test("held by another repository now : refused, as is a file outside the repository", async () => {
    write("design", "categories.yaml", CATEGORIES);
    await assert.rejects(keyed.readKeyedFile({ usage: "categories", repository: "other", file: "categories.yaml" }), { status: 409 });
    await assert.rejects(keyed.readKeyedFile({ usage: "categories", repository: "design", file: "../x.yaml" }), { status: 400 });
  });

  describe("in their local folder (CONSTANTS_PATH)", () => {
    let forms;
    let before;
    let backups;
    beforeEach(() => {
      before = { forms: realConfig.constantsPath, backups: appConfig.formsBackupPath };
      forms = fs.mkdtempSync(path.join(os.tmpdir(), "af-constants-"));
      backups = fs.mkdtempSync(path.join(os.tmpdir(), "af-backups-"));
      // the local section, where the disk store keeps it (helpers/diskContent.mjs)
      realConfig.constantsPath = forms;
      appConfig.formsBackupPath = backups;
      fx.reset({ repositories: [], settings: [{ id: 1, config_yaml: null, config_source: null }] });
    });
    afterEach(() => {
      realConfig.constantsPath = before.forms;
      appConfig.formsBackupPath = before.backups;
    });

    test("saved whole (its earlier versions kept by the database store)", async () => {
      fs.writeFileSync(path.join(forms, "constants.yaml"), CONSTANTS);
      const next = CONSTANTS + "  # the mail relay\n  smtp: mail01\n";
      await keyed.writeKeyedFile({ usage: "constants", repository: "", file: "constants.yaml" }, next, keyed.hashOf(CONSTANTS));
      // it had no document start marker : the save gives it one
      assert.equal(fs.readFileSync(path.join(forms, "constants.yaml"), "utf8"), `---\n${next}`);
    });

    test("no file holds them yet : none to read, a 404", async () => {
      await assert.rejects(keyed.readKeyedFile({ usage: "categories", repository: "", file: "categories.yaml" }), { status: 404, message: /does not give the categories/ });
    });
  });
});

describe("the execution environments", () => {
  test("read and saved byte for byte, comments kept", async () => {
    const marked = `---\n${RTE}`;
    write("images", "rte-vmware/rte.yaml", marked);
    const got = await keyed.readKeyedFile({ usage: "rte", repository: "images", file: "rte-vmware/rte.yaml" });
    assert.equal(got.text, marked);
    const next = marked.replace('    python: "3.14"\n', '    python: "3.14" # the newest\n    os_packages:\n      - sshpass\n');
    await keyed.writeKeyedFile({ usage: "rte", repository: "images", file: "rte-vmware/rte.yaml" }, next, got.hash);
    assert.equal(read("images", "rte-vmware/rte.yaml"), next);
  });

  test("a file without the document start marker : saved changed, it starts with ---", async () => {
    write("images", "rte-vmware/rte.yaml", RTE);
    const next = RTE.replace('"3.14"', '"3.13"');
    const saved = await keyed.writeKeyedFile({ usage: "rte", repository: "images", file: "rte-vmware/rte.yaml" }, next, keyed.hashOf(RTE));
    assert.equal(read("images", "rte-vmware/rte.yaml"), `---\n${next}`);
    assert.equal(saved.hash, keyed.hashOf(`---\n${next}`));
  });

  test("a name another file gives, in any repository used for them : refused", async () => {
    write("images", "a.yaml", RTE);
    write("more", "b.yaml", "runner_rte:\n  - name: rte-other\n");
    const text = read("images", "a.yaml");
    await assert.rejects(keyed.writeKeyedFile({ usage: "rte", repository: "images", file: "a.yaml" }, RTE.replace("rte-vmware", "rte-other"), keyed.hashOf(text)), { status: 409, message: /'rte-other' exists already \(more\/b.yaml\)/ });
    await assert.rejects(keyed.writeKeyedFile({ usage: "rte", repository: "images", file: "a.yaml" }, RTE + "  - name: rte-vmware\n", keyed.hashOf(text)), { status: 409, message: /given twice/ });
  });

  test("a definition that is not valid : refused with its name", async () => {
    write("images", "a.yaml", RTE);
    await assert.rejects(keyed.writeKeyedFile({ usage: "rte", repository: "images", file: "a.yaml" }, RTE.replace('"3.14"', '"2.7"'), keyed.hashOf(RTE)), { status: 400, message: /Execution environment 'rte-vmware': python must be one of/ });
    await assert.rejects(keyed.writeKeyedFile({ usage: "rte", repository: "images", file: "a.yaml" }, "runner_rte: {}\n", keyed.hashOf(RTE)), { status: 400, message: /must be a list/ });
    assert.equal(read("images", "a.yaml"), RTE);
  });

  test("a repository not used for them, a file not giving them : refused", async () => {
    write("images", "notes.yaml", "notes: 1\n");
    await assert.rejects(keyed.readKeyedFile({ usage: "rte", repository: "design", file: "a.yaml" }), { status: 400 });
    await assert.rejects(keyed.readKeyedFile({ usage: "rte", repository: "images", file: "notes.yaml" }), { status: 404 });
  });

  test("the image list follows the file saved at once", async () => {
    write("images", "a.yaml", RTE);
    const { listImages } = await import("../src/lib/eeImages.js");
    assert.deepEqual((await listImages()).map((f) => f.name), ["rte-vmware"]);
    await keyed.writeKeyedFile({ usage: "rte", repository: "images", file: "a.yaml" }, RTE + "  - name: rte-net\n", keyed.hashOf(RTE));
    assert.deepEqual((await listImages()).map((f) => f.name), ["rte-net", "rte-vmware"]);
    assert.deepEqual(YAML.parse(read("images", "a.yaml")).runner_rte.map((e) => e.name), ["rte-vmware", "rte-net"]);
  });

  test("a file gives runner_execution_environments:, or runner_rte: (before 7.10.0), not both", async () => {
    write("images", "a.yaml", RTE);
    const renamed = RTE.replace("runner_rte:", "runner_execution_environments:");
    const saved = await keyed.writeKeyedFile({ usage: "rte", repository: "images", file: "a.yaml" }, renamed, keyed.hashOf(RTE));
    assert.deepEqual(YAML.parse(read("images", "a.yaml")).runner_execution_environments.map((e) => e.name), ["rte-vmware"]);
    await assert.rejects(keyed.writeKeyedFile({ usage: "rte", repository: "images", file: "a.yaml" }, renamed + "runner_rte:\n  - name: rte-old\n", saved.hash), {
      status: 400,
      message: /keep 'runner_execution_environments:' only/,
    });
  });
});
