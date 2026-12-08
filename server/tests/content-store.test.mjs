// The Designer's files in the database (lib/contentStore.js) : a file comes back byte for byte
// (comments, binary, mode) ; a save over a file changed meanwhile is refused ; a local file keeps
// its last versions, a repository's none ; paths are case-sensitive and checked ; a root's
// version moves on every change ; an import replaces a root's files exactly ; a repository's
// files follow its rename and go with its deletion.
import { describe, test, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ------------------------------------------------------------------
// the two tables and cache_epochs, in memory : the statements the store sends
// ------------------------------------------------------------------
let files = [];
let versionsRows = [];
let epochs = new Map();
let nextId = 1;
let tick = 0;
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");

function run(sql, p = []) {
  const s = sql.replace(/\s+/g, " ").trim();
  if (s.startsWith("SELECT version FROM AnsibleForms.`cache_epochs`")) {
    return epochs.has(p[0]) ? [{ version: epochs.get(p[0]) }] : [];
  }
  if (s.startsWith("INSERT INTO AnsibleForms.`cache_epochs`")) {
    epochs.set(p[0], (epochs.get(p[0]) || 0) + 1);
    return { affectedRows: 1 };
  }
  if (
    s.startsWith("SELECT") &&
    s.includes("FROM AnsibleForms.`content_file_versions` v JOIN")
  ) {
    const f = files.find(
      (x) => x.repository === "" && x.kind === p[0] && x.path_key === p[1],
    );
    let out = versionsRows.filter((v) => f && v.file_id === f.id);
    if (s.includes("AND v.id = ?")) out = out.filter((v) => v.id === p[2]);
    return out.sort((a, b) => b.saved_at - a.saved_at || b.id - a.id);
  }
  if (
    s.startsWith("SELECT") &&
    s.includes("FROM AnsibleForms.`content_files`")
  ) {
    let out = files.filter((x) => x.repository === p[0] && x.kind === p[1]);
    if (s.includes("path_key = ?"))
      out = out.filter((x) => x.path_key === p[2]);
    return out
      .map((x) => ({ ...x }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
  if (s.startsWith("INSERT INTO AnsibleForms.`content_files`")) {
    const [
      repository,
      kind,
      path,
      path_key,
      content,
      sha256,
      size,
      mode,
      modified_by,
    ] = p;
    if (
      files.some(
        (x) =>
          x.repository === repository &&
          x.kind === kind &&
          x.path_key === path_key,
      )
    )
      throw new Error("ER_DUP_ENTRY");
    files.push({
      id: nextId++,
      repository,
      kind,
      path,
      path_key,
      content,
      sha256,
      size,
      mode,
      modified_by,
      modified_at: ++tick,
    });
    return { affectedRows: 1 };
  }
  if (s.startsWith("UPDATE AnsibleForms.`content_files` SET content")) {
    const f = files.find((x) => x.id === p[5]);
    Object.assign(f, {
      content: p[0],
      sha256: p[1],
      size: p[2],
      mode: p[3],
      modified_by: p[4],
      modified_at: ++tick,
    });
    return { affectedRows: 1 };
  }
  if (
    s.startsWith(
      "UPDATE AnsibleForms.`content_files` SET repository = ?, kind = ?, path",
    )
  ) {
    const [repository, kind, path, path_key, , fromRepo, fromKind, fromKey] = p;
    const f = files.find(
      (x) =>
        x.repository === fromRepo &&
        x.kind === fromKind &&
        x.path_key === fromKey,
    );
    if (!f) return { affectedRows: 0 };
    Object.assign(f, { repository, kind, path, path_key });
    return { affectedRows: 1 };
  }
  if (
    s.startsWith("UPDATE AnsibleForms.`content_files` SET repository = ? WHERE")
  ) {
    let n = 0;
    for (const f of files)
      if (f.repository === p[1] && f.kind === "") ((f.repository = p[0]), n++);
    return { affectedRows: n };
  }
  if (s.startsWith("DELETE FROM AnsibleForms.`content_files` WHERE id = ?")) {
    files = files.filter((x) => x.id !== p[0]);
    versionsRows = versionsRows.filter((v) => v.file_id !== p[0]);
    return { affectedRows: 1 };
  }
  if (
    s.startsWith(
      "DELETE FROM AnsibleForms.`content_files` WHERE repository = ?",
    )
  ) {
    const before = files.length;
    files = files.filter((x) => !(x.repository === p[0] && x.kind === ""));
    return { affectedRows: before - files.length };
  }
  if (s.startsWith("INSERT INTO AnsibleForms.`content_file_versions`")) {
    versionsRows.push({
      id: nextId++,
      file_id: p[0],
      content: p[1],
      sha256: p[2],
      saved_by: p[3],
      saved_at: ++tick,
    });
    return { affectedRows: 1 };
  }
  if (s.startsWith("DELETE FROM AnsibleForms.`content_file_versions`")) {
    const mine = versionsRows
      .filter((v) => v.file_id === p[0])
      .sort((a, b) => b.saved_at - a.saved_at || b.id - a.id);
    const kept = new Set(mine.slice(0, 10).map((v) => v.id));
    versionsRows = versionsRows.filter(
      (v) => v.file_id !== p[0] || kept.has(v.id),
    );
    return { affectedRows: 1 };
  }
  throw new Error(`unexpected statement: ${s}`);
}

vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, p) => run(sql, p),
    // a transaction : the statements on a copy, kept only when the callback returns
    transaction: async (fn) => {
      const saved = {
        files: structuredClone(files),
        versionsRows: structuredClone(versionsRows),
        epochs: new Map(epochs),
        nextId,
      };
      try {
        return await fn(async (sql, p) => run(sql, p));
      } catch (e) {
        ({ files, versionsRows, nextId } = saved);
        epochs = saved.epochs;
        throw e;
      }
    },
  },
}));

const store = (await import("../src/lib/contentStore.js")).default;

beforeEach(() => {
  files = [];
  versionsRows = [];
  epochs = new Map();
  nextId = 1;
  tick = 0;
});

const local = { kind: "categories" };
const repo = { repository: "forms-repo" };

describe("a file comes back as it was saved", () => {
  test("text with its comments and layout, byte for byte", async () => {
    const text =
      "# the categories\ncontroller_categories:\n  - name: Default   # kept\n\n    icon: bars\n";
    await store.write(local, "categories.yaml", text, {
      baseHash: null,
      user: "admin",
    });
    expect(await store.readText(local, "categories.yaml")).toBe(text);
  });

  test("a binary file and its mode", async () => {
    const bin = Buffer.from([0, 1, 2, 255, 0, 10]);
    await store.write(repo, "inv/script.py", bin, { mode: 0o755 });
    const f = await store.read(repo, "inv/script.py");
    expect(Buffer.compare(f.content, bin)).toBe(0);
    expect(f.mode).toBe(0o755);
    expect(f.sha256).toBe(hash(bin));
  });

  test("paths are case-sensitive, as git's", async () => {
    await store.write(repo, "Deploy.yaml", "a: 1\n");
    await store.write(repo, "deploy.yaml", "a: 2\n");
    expect((await store.list(repo)).map((f) => f.path)).toEqual([
      "Deploy.yaml",
      "deploy.yaml",
    ]);
  });

  test("a missing file reads as null", async () => {
    expect(await store.read(local, "none.yaml")).toBeNull();
    expect(await store.readText(local, "none.yaml")).toBeNull();
  });
});

describe("a save over a file changed meanwhile is refused", () => {
  test("the sha256 read must still be the file's", async () => {
    const first = await store.write(local, "categories.yaml", "a: 1\n", {
      baseHash: null,
    });
    await store.write(local, "categories.yaml", "a: 2\n", {
      baseHash: first.sha256,
    });
    await expect(
      store.write(local, "categories.yaml", "a: 3\n", {
        baseHash: first.sha256,
      }),
    ).rejects.toThrow(/changed since it was read/);
    expect(await store.readText(local, "categories.yaml")).toBe("a: 2\n");
  });

  test("a new file may not replace one created meanwhile", async () => {
    await store.write(local, "categories.yaml", "a: 1\n", { baseHash: null });
    await expect(
      store.write(local, "categories.yaml", "a: 2\n", { baseHash: null }),
    ).rejects.toThrow(/changed since it was read/);
  });

  test("a delete too", async () => {
    const first = await store.write(local, "categories.yaml", "a: 1\n");
    await store.write(local, "categories.yaml", "a: 2\n");
    await expect(
      store.remove(local, "categories.yaml", { baseHash: first.sha256 }),
    ).rejects.toThrow(/changed since it was read/);
    expect(await store.remove(local, "categories.yaml")).toBe(true);
    expect(await store.remove(local, "categories.yaml")).toBe(false);
  });

  test("the same content is no change", async () => {
    await store.write(local, "categories.yaml", "a: 1\n");
    const again = await store.write(local, "categories.yaml", "a: 1\n");
    expect(again.changed).toBe(false);
  });
});

describe("versions", () => {
  test("a local file keeps its last ten, newest first, and can be read back", async () => {
    for (let i = 0; i < 13; i++)
      await store.write(local, "categories.yaml", `a: ${i}\n`, {
        user: `u${i}`,
      });
    const list = await store.versions(local, "categories.yaml");
    expect(list).toHaveLength(10);
    const newest = await store.versionOf(local, "categories.yaml", list[0].id);
    expect(newest.content.toString()).toBe("a: 11\n");
    expect(newest.savedBy).toBe("u12");
  });

  test("a repository's file has git's history instead", async () => {
    await store.write(repo, "a.yaml", "a: 1\n");
    await store.write(repo, "a.yaml", "a: 2\n");
    expect(versionsRows).toHaveLength(0);
    expect(await store.versions(repo, "a.yaml")).toEqual([]);
    expect(await store.versionOf(repo, "a.yaml", 1)).toBeNull();
  });
});

describe("checks", () => {
  test.each([
    "",
    "/abs.yaml",
    "../up.yaml",
    "a/../b.yaml",
    "a//b.yaml",
    "a\\b.yaml",
    "x".repeat(513),
  ])("refuses the path %j", async (p) => {
    await expect(store.write(local, p, "a: 1\n")).rejects.toThrow(
      /not a valid file path/,
    );
  });

  test("refuses a file over the size limit", async () => {
    await expect(
      store.write(local, "big.yaml", Buffer.alloc(store.MAX_CONTENT_BYTES + 1)),
    ).rejects.toThrow(/larger than 2 MB/);
  });

  test("refuses an unknown local section, and a root with both", async () => {
    await expect(
      store.write({ kind: "playbooks" }, "a.yml", "x"),
    ).rejects.toThrow(/Unknown local section/);
    expect(() => store.rootOf({ repository: "r", kind: "forms" })).toThrow(
      /not both/,
    );
  });
});

describe("a root's version", () => {
  test("moves on each change only", async () => {
    expect(await store.version(local)).toBe(0);
    await store.write(local, "categories.yaml", "a: 1\n");
    const v1 = await store.version(local);
    await store.write(local, "categories.yaml", "a: 1\n");
    expect(await store.version(local)).toBe(v1);
    await store.remove(local, "categories.yaml");
    expect(await store.version(local)).toBeGreaterThan(v1);
    expect(await store.version({ kind: "constants" })).toBe(0);
  });
});

describe("an import replaces a root's files exactly", () => {
  test("adds, changes, removes and leaves the rest", async () => {
    await store.write(repo, "keep.yaml", "k: 1\n");
    await store.write(repo, "change.yaml", "c: 1\n");
    await store.write(repo, "gone.yaml", "g: 1\n");
    const v1 = await store.version(repo);
    const out = await store.replaceAll(repo, [
      { path: "keep.yaml", content: "k: 1\n" },
      { path: "change.yaml", content: "c: 2\n" },
      { path: "new/added.yaml", content: "n: 1\n", mode: 0o755 },
    ]);
    expect(out).toEqual({
      added: ["new/added.yaml"],
      changed: ["change.yaml"],
      removed: ["gone.yaml"],
    });
    expect((await store.list(repo)).map((f) => f.path)).toEqual([
      "change.yaml",
      "keep.yaml",
      "new/added.yaml",
    ]);
    expect(await store.version(repo)).toBeGreaterThan(v1);
  });

  test("nothing changed : the version stays", async () => {
    await store.replaceAll(repo, [{ path: "a.yaml", content: "a\n" }]);
    const v = await store.version(repo);
    expect(
      await store.replaceAll(repo, [{ path: "a.yaml", content: "a\n" }]),
    ).toEqual({ added: [], changed: [], removed: [] });
    expect(await store.version(repo)).toBe(v);
  });

  test("a restore keeps a local file's earlier content as a version", async () => {
    await store.write(local, "categories.yaml", "a: 1\n");
    await store.replaceAll(
      local,
      [{ path: "categories.yaml", content: "a: 0\n" }],
      { keepVersions: true },
    );
    expect(await store.versions(local, "categories.yaml")).toHaveLength(1);
  });

  test("a bad file refuses the whole import", async () => {
    await store.write(repo, "a.yaml", "a\n");
    await expect(
      store.replaceAll(repo, [{ path: "../x", content: "x" }]),
    ).rejects.toThrow(/not a valid file path/);
    expect((await store.list(repo)).map((f) => f.path)).toEqual(["a.yaml"]);
  });
});

describe("moves and repositories", () => {
  test("local files into a repository keep their content", async () => {
    await store.write({ kind: "forms" }, "net.yaml", "forms: []\n");
    expect(
      await store.move({ kind: "forms" }, repo, [
        { from: "net.yaml", to: "forms/net.yaml" },
      ]),
    ).toBe(1);
    expect(await store.readText(repo, "forms/net.yaml")).toBe("forms: []\n");
    expect(await store.list({ kind: "forms" })).toEqual([]);
  });

  test("a move onto a taken path, or of a file gone, is refused whole", async () => {
    await store.write({ kind: "forms" }, "a.yaml", "a\n");
    await store.write(repo, "a.yaml", "b\n");
    await expect(
      store.move({ kind: "forms" }, repo, [{ from: "a.yaml", to: "a.yaml" }]),
    ).rejects.toThrow(/already exists/);
    await expect(
      store.move({ kind: "forms" }, repo, [
        { from: "none.yaml", to: "x.yaml" },
      ]),
    ).rejects.toThrow(/is gone/);
    expect(await store.readText({ kind: "forms" }, "a.yaml")).toBe("a\n");
  });

  test("a renamed repository keeps its files, a deleted one loses them", async () => {
    await store.write(repo, "a.yaml", "a\n");
    await store.write({ kind: "forms" }, "a.yaml", "local\n");
    expect(await store.renameRepository("forms-repo", "renamed")).toBe(1);
    expect(await store.readText({ repository: "renamed" }, "a.yaml")).toBe(
      "a\n",
    );
    expect(await store.removeRepository("renamed")).toBe(1);
    expect(await store.list({ repository: "renamed" })).toEqual([]);
    expect(await store.readText({ kind: "forms" }, "a.yaml")).toBe("local\n");
  });
});

describe("a tree's hash", () => {
  test("depends on paths, contents and modes only", async () => {
    await store.write(repo, "inv/hosts", "h\n");
    const h1 = await store.treeHash(repo, { prefix: "inv" });
    await store.write(repo, "other.yaml", "o\n");
    expect(await store.treeHash(repo, { prefix: "inv" })).toBe(h1);
    await store.write(repo, "inv/hosts", "h\n", { mode: 0o755 });
    expect(await store.treeHash(repo, { prefix: "inv" })).not.toBe(h1);
  });
});
