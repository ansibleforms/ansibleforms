// A forms file that is a ytt template (USE_YTT) is read only in the designer : the designer has the
// template's result, and a save wrote that result over the template. A save changing such a file is
// refused before anything is written, its forms sent as they were loaded leave it as it is, and the
// other forms files are saved as ever.
import { describe, test, expect, vi, beforeEach, afterAll } from "vitest";
import fs from "fs";
import path from "path";
import yaml from "yaml";

vi.setConfig({ testTimeout: 30000 });

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const dirs = vi.hoisted(() => {
  const nodeFs = require("fs");
  const nodeOs = require("os");
  const nodePath = require("path");
  const root = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "af-templates-"));
  return { root, forms: nodePath.join(root, "forms"), config: nodePath.join(root, "config.yaml"), bin: nodePath.join(root, "bin"), path: process.env.PATH };
});
const appConfig = vi.hoisted(() => ({ useYtt: true, yttLibData: {} }));

vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));
vi.mock("../config/app.config.js", () => ({
  default: Object.assign(appConfig, { formsFolderPath: dirs.forms, configPath: dirs.config, formsBackupPath: path.join(dirs.root, "backups"), formsStagingPath: path.join(dirs.root, "staging"), repoPath: path.join(dirs.root, "repos") }),
}));
// local mode : no forms repository, the base config in a file
vi.mock("../src/models/repository.model.js", () => ({
  default: { getFormsFolders: async () => [], getConfigPath: async () => null, claimForWrite: async () => null, releaseWrite: async () => {} },
}));
vi.mock("../src/models/settings.model.js", () => ({
  default: { findConfigYaml: async () => ({}), resolveConfigInDatabase: () => false, moveBaseKeysToFilesQuietly: async () => [], getActiveConfig: async () => "" },
}));

// ytt itself is not in the test image : a script giving a file's result from the one beside it
// (<file>.result), a file without one as it is, and failing on a file with a .fails beside it
fs.mkdirSync(dirs.bin, { recursive: true });
fs.writeFileSync(path.join(dirs.bin, "ytt"), '#!/bin/sh\n[ -f "$2.fails" ] && exit 1\nif [ -f "$2.result" ]; then cat "$2.result"; else cat "$2"; fi\n', { mode: 0o755 });
process.env.PATH = `${dirs.bin}${path.delimiter}${dirs.path}`;
afterAll(() => {
  process.env.PATH = dirs.path;
  fs.rmSync(dirs.root, { recursive: true, force: true });
});

const { default: Form } = await import("../src/models/form.model.js");
const { default: Errors } = await import("../src/lib/errors.js");
// the snapshot before a save is not what is tested here
Form.backup = async () => null;

const roles = [{ name: "admin", groups: ["local/admins"] }, { name: "default", groups: [] }];
const categories = [{ name: "Default", icon: "bars" }];
const save = (forms) => Form.save({ forms: yaml.stringify({ categories, roles, constants: {}, forms }) });
const read = (file) => fs.readFileSync(path.join(dirs.forms, file), "utf8");
const write = (file, text) => fs.writeFileSync(path.join(dirs.forms, file), text);
const form = (name) => ({ name, type: "ansible", playbook: "x.yaml", roles: ["default"], categories: [], fields: [] });
const loadedForms = async () => (await Form.load(undefined, undefined, true)).forms;

const template = '#@ load("@ytt:data", "data")\n#@ for name in data.values.names:\n- name: #@ name\n  type: ansible\n  playbook: x.yaml\n  roles: [default]\n  categories: []\n  fields: []\n#@ end\n';

beforeEach(() => {
  appConfig.useYtt = true;
  fs.rmSync(dirs.forms, { recursive: true, force: true });
  fs.mkdirSync(dirs.forms, { recursive: true });
  fs.writeFileSync(dirs.config, yaml.stringify({ categories, roles, constants: {} }));
  write("template.yaml", template);
  write("template.yaml.result", yaml.stringify([form("One"), form("Two")]));
  write("plain.yaml", yaml.stringify(form("Plain")));
});

/** Expects a save refused as a conflict naming the template, with every file left as it was. */
async function expectRefused(forms) {
  const before = fs.readdirSync(dirs.forms).map((f) => [f, read(f)]);
  const err = await save(forms).then(() => null, (e) => e);
  expect(err).toBeInstanceOf(Errors.ConflictError);
  expect(err.message).toMatch(/'template\.yaml' is a ytt template/);
  expect(fs.readdirSync(dirs.forms).map((f) => [f, read(f)])).toEqual(before);
}

describe("a forms file that is a ytt template", () => {
  test("is told to the designer, and no other file is", async () => {
    const forms = await loadedForms();
    expect(forms.map((f) => f.name).sort()).toEqual(["One", "Plain", "Two"]);
    expect(await Form.templatedFiles(forms)).toEqual(["\0template.yaml"]);
  });

  test("a form of it edited is refused, with nothing written, the other files' changes included", async () => {
    const forms = await loadedForms();
    await expectRefused(forms.map((f) => ({ ...f, description: "edited" })));
  });

  test("a form of it renamed, deleted or moved to another file is refused", async () => {
    const forms = await loadedForms();
    await expectRefused(forms.map((f) => (f.name === "One" ? { ...f, name: "Uno" } : f)));
    await expectRefused(forms.filter((f) => f.name !== "One"));
    await expectRefused(forms.map((f) => (f.name === "One" ? { ...f, source: "plain.yaml" } : f)));
  });

  test("the file renamed or deleted is refused", async () => {
    const forms = await loadedForms();
    await expectRefused(forms.map((f) => (f.source === "template.yaml" ? { ...f, source: "new.yaml" } : f)));
    await expectRefused(forms.filter((f) => f.source !== "template.yaml"));
  });

  test("a form added to it is refused", async () => {
    await expectRefused([...(await loadedForms()), { ...form("New"), source: "template.yaml" }]);
  });

  test("another file is saved, the template left byte for byte", async () => {
    const forms = await loadedForms();
    await save(forms.map((f) => (f.name === "Plain" ? { ...f, description: "edited" } : f)));
    expect(yaml.parse(read("plain.yaml")).description).toBe("edited");
    expect(read("template.yaml")).toBe(template);
  });

  test("one with a directive only at the end of a line is one too", async () => {
    const inline = 'name: #@ "In" + "line"\ntype: ansible\nplaybook: x.yaml\nroles: [default]\ncategories: []\nfields: []\n';
    write("template.yaml", inline);
    write("template.yaml.result", yaml.stringify(form("Inline")));
    const forms = await loadedForms();
    expect(await Form.templatedFiles(forms)).toEqual(["\0template.yaml"]);
    await expectRefused(forms.map((f) => (f.name === "Inline" ? { ...f, description: "edited" } : f)));
  });

  test("one with a form that does not load does not hold the other files back", async () => {
    write("template.yaml.result", yaml.stringify([form("One"), { name: "Broken", type: "ansible" }]));
    const forms = await loadedForms();
    expect(forms.map((f) => f.name).sort()).toEqual(["One", "Plain"]);
    await save(forms.map((f) => (f.name === "Plain" ? { ...f, description: "edited" } : f)));
    expect(yaml.parse(read("plain.yaml")).description).toBe("edited");
    expect(read("template.yaml")).toBe(template);
  });

  test("one ytt fails on is not removed by a save, nor written over", async () => {
    // valid forms as it is written, so only its directive tells it is a template
    const failing = `#@ load("@ytt:data", "data")\n${yaml.stringify(form("Fails"))}`;
    write("template.yaml", failing);
    write("template.yaml.fails", "");
    const forms = await loadedForms();
    expect(forms.map((f) => f.name)).toEqual(["Plain"]);
    await save(forms.map((f) => ({ ...f, description: "edited" })));
    expect(yaml.parse(read("plain.yaml")).description).toBe("edited");
    expect(read("template.yaml")).toBe(failing);
    await expectRefused([...forms, { ...form("Fails"), source: "template.yaml" }]);
  });
});

test("without ytt a comment at the end of a line is no directive", async () => {
  appConfig.useYtt = false;
  fs.rmSync(path.join(dirs.forms, "template.yaml"));
  write("plain.yaml", `name: Plain #@ a comment\n${yaml.stringify(form("Plain")).split("\n").slice(1).join("\n")}`);
  const forms = await loadedForms();
  expect(await Form.templatedFiles(forms)).toEqual([]);
  await save(forms.map((f) => ({ ...f, description: "edited" })));
  expect(yaml.parse(read("plain.yaml")).description).toBe("edited");
});
