// A repository's Designer files read into the database (lib/repoContent.js) : only the files its
// usages read, each once whatever usages read it ; hidden entries never ; a link inside read as
// its file, one outside skipped ; a file too large skipped ; a repository turned off or not cloned
// keeps what the database has, one gone loses it ; a playbooks-only repository keeps nothing.
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

let repoRow = null;
let root = "";
let replaced = null;
let removed = null;

vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql) => {
      if (sql.includes("FROM AnsibleForms.`repositories` WHERE name = ?"))
        return repoRow ? [repoRow] : [];
      if (sql.includes("FROM AnsibleForms.`repositories` ORDER BY id"))
        return repoRow ? [{ name: repoRow.name }] : [];
      throw new Error(`unexpected: ${sql}`);
    },
  },
}));
vi.mock("../src/models/repo.model.js", () => ({
  default: { isValidName: (n) => /^[\w.-]+$/.test(n), folderOf: () => root },
}));
vi.mock("../src/lib/contentStore.js", () => ({
  default: {
    MAX_CONTENT_BYTES: 2 * 1024 * 1024,
    replaceAll: async (r, files) => {
      replaced = { root: r, files };
      return { added: files.map((f) => f.path), changed: [], removed: [] };
    },
    removeRepository: async (name) => {
      removed = name;
      return 1;
    },
  },
}));

const { importRepositoryContent } = await import("../src/lib/repoContent.js");

const put = (rel, text, mode) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  if (mode) fs.chmodSync(abs, mode);
};
const paths = () => replaced.files.map((f) => f.path).sort();
const flags = (on) => ({
  name: "r1",
  enabled: 1,
  ...Object.fromEntries(on.map((f) => [`use_for_${f}`, 1])),
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "af-repocontent-"));
  replaced = null;
  removed = null;
  put("playbooks/site.yml", "- hosts: all\n  tasks: []\n");
  put("roles/web/tasks/main.yml", "- debug: msg=hi\n");
  put(".git/config", "[core]\n");
  put(".github/workflows/ci.yml", "on: push\n");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("what each usage reads", () => {
  test("forms : the forms folder whole, vars/ and an old config.yaml, no playbooks", async () => {
    put("forms/net.yaml", "forms: []\n");
    put("forms/lib/helpers.star", "def x(): pass\n");
    put("vars/common.yaml", "a: 1\n");
    put("config.yaml", "roles: []\n");
    repoRow = flags(["forms"]);
    await importRepositoryContent("r1");
    expect(paths()).toEqual([
      "config.yaml",
      "forms/lib/helpers.star",
      "forms/net.yaml",
      "vars/common.yaml",
    ]);
  });

  test("forms at the root : its YAML and lib/, so its playbooks' YAML too", async () => {
    put("net.yaml", "forms: []\n");
    put("lib/x.star", "x\n");
    repoRow = flags(["forms"]);
    await importRepositoryContent("r1");
    expect(paths()).toEqual([
      "lib/x.star",
      "net.yaml",
      "playbooks/site.yml",
      "roles/web/tasks/main.yml",
    ]);
  });

  test("categories, constants, roles, rte : the YAML giving their key at the top", async () => {
    put(
      "categories/categories.yaml",
      "controller_categories:\n  - name: Default\n",
    );
    put("constants/constants.yaml", "controller_constants:\n  a: 1\n");
    put("roles.yaml", "controller_roles:\n  - name: admin\n");
    put("rte-a/rte.yaml", "runner_execution_environments:\n  - name: a\n");
    put("creds.yaml", "controller_credentials:\n  - name: c\n");
    repoRow = flags(["categories", "constants", "roles", "rte"]);
    await importRepositoryContent("r1");
    expect(paths()).toEqual([
      "categories/categories.yaml",
      "constants/constants.yaml",
      "roles.yaml",
      "rte-a/rte.yaml",
    ]);
  });

  test("a key off is not read", async () => {
    put("categories.yaml", "controller_categories:\n  - name: Default\n");
    put("constants.yaml", "controller_constants:\n  a: 1\n");
    repoRow = flags(["categories"]);
    await importRepositoryContent("r1");
    expect(paths()).toEqual(["categories.yaml"]);
  });

  test("workflows : the YAML naming a workflows key", async () => {
    put("wf/deploy.yaml", "controller_workflows:\n  - name: deploy\n");
    repoRow = flags(["workflows"]);
    await importRepositoryContent("r1");
    expect(paths()).toEqual(["wf/deploy.yaml"]);
  });

  test("inventories : the whole tree with modes, each file once with other usages on", async () => {
    put("group_vars/all.yml", "x: 1\n");
    put("hosts.py", "#!/usr/bin/env python3\n", 0o755);
    put("forms/net.yaml", "forms: []\n");
    repoRow = flags(["inventories", "forms", "workflows"]);
    await importRepositoryContent("r1");
    expect(paths()).toEqual([
      "forms/net.yaml",
      "group_vars/all.yml",
      "hosts.py",
      "playbooks/site.yml",
      "roles/web/tasks/main.yml",
    ]);
    expect(replaced.files.find((f) => f.path === "hosts.py").mode).toBe(0o755);
  });

  test("a playbooks-only repository keeps nothing", async () => {
    repoRow = flags(["playbooks"]);
    await importRepositoryContent("r1");
    expect(replaced.files).toEqual([]);
  });
});

describe("what is skipped", () => {
  test("links : inside read as the file, outside skipped and said", async () => {
    put("group_vars/common.yml", "c: 1\n");
    fs.symlinkSync(
      path.join(root, "group_vars/common.yml"),
      path.join(root, "group_vars/all.yml"),
    );
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "af-outside-"));
    fs.writeFileSync(path.join(outside, "secret.yml"), "s: 1\n");
    fs.symlinkSync(
      path.join(outside, "secret.yml"),
      path.join(root, "leak.yml"),
    );
    repoRow = flags(["inventories"]);
    const lines = await importRepositoryContent("r1");
    expect(paths()).toContain("group_vars/all.yml");
    expect(
      replaced.files
        .find((f) => f.path === "group_vars/all.yml")
        .content.toString(),
    ).toBe("c: 1\n");
    expect(paths()).not.toContain("leak.yml");
    expect(lines).toMatch(/leak\.yml \(a link outside the repository\)/);
    fs.rmSync(outside, { recursive: true, force: true });
  });

  test("a file too large is skipped and said", async () => {
    put("big.bin", Buffer.alloc(2 * 1024 * 1024 + 1));
    repoRow = flags(["inventories"]);
    const lines = await importRepositoryContent("r1");
    expect(paths()).not.toContain("big.bin");
    expect(lines).toMatch(/big\.bin \(larger than 2 MB\)/);
  });
});

describe("the repository's state", () => {
  test("turned off, or not cloned : the database keeps what it has", async () => {
    repoRow = { ...flags(["forms"]), enabled: 0 };
    expect(await importRepositoryContent("r1")).toBe("");
    expect(replaced).toBeNull();
    repoRow = flags(["forms"]);
    root = path.join(os.tmpdir(), "af-none-here");
    expect(await importRepositoryContent("r1")).toBe("");
    expect(replaced).toBeNull();
  });

  test("gone : its files go too", async () => {
    repoRow = null;
    await importRepositoryContent("r1");
    expect(removed).toBe("r1");
  });

  test("the output says what changed", async () => {
    put("forms/net.yaml", "forms: []\n");
    repoRow = flags(["forms"]);
    expect(await importRepositoryContent("r1")).toMatch(
      /Designer files: 1 added/,
    );
  });
});
