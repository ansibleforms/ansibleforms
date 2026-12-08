// A new forms repository, the only one and empty : the local forms (in the database) move into its
// forms folder, each at its own path, written into its working tree for the first Push
// (Repository.seedFormsRepo). One that holds forms already, or a second forms repository, takes
// none.
import { describe, test, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// the local forms and the repository's working tree : in the test's folders (helpers/diskContent.mjs)
vi.mock("../src/lib/contentStore.js", async () => await import("./helpers/diskContent.mjs"));
vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));
vi.mock("../src/models/repo.model.js", () => ({
  default: { folderOf: () => globalThis.afSeedRepo, isValidName: () => true },
  repoFolder: () => globalThis.afSeedRepo,
}));

const { setLocalFolders } = await import("./helpers/realConfig.mjs");
const { default: Repository } = await import("../src/models/repository.model.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "af-seed-"));
const put = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
let local;

beforeEach(async () => {
  local = tmp();
  globalThis.afSeedRepo = tmp();
  await setLocalFolders({ forms: local });
  Repository.findFormsRepositories = async () => [{ id: 1, name: "demo" }];
});

describe("a new forms repository seeded with the local forms", () => {
  test("each local form moves into its forms folder, at its own path, written into the tree", async () => {
    put(local, "deploy.yaml", "name: Deploy\n");
    put(local, "team/nested.yaml", "name: Nested\n");
    const out = await Repository.seedFormsRepo("demo");
    expect(out).toMatch(/the local designer forms moved into it/);
    expect(fs.readFileSync(path.join(globalThis.afSeedRepo, "forms/deploy.yaml"), "utf8")).toBe("name: Deploy\n");
    expect(fs.readFileSync(path.join(globalThis.afSeedRepo, "forms/team/nested.yaml"), "utf8")).toBe("name: Nested\n");
    // moved, not copied : the local forms are gone
    expect(fs.readdirSync(local)).toEqual([]);
  });

  test("a repository that holds forms already, or a second forms repository, takes none", async () => {
    put(local, "deploy.yaml", "name: Deploy\n");
    put(globalThis.afSeedRepo, "forms/theirs.yaml", "name: Theirs\n");
    expect(await Repository.seedFormsRepo("demo")).toBe("");
    fs.rmSync(path.join(globalThis.afSeedRepo, "forms"), { recursive: true });
    Repository.findFormsRepositories = async () => [{ id: 1, name: "demo" }, { id: 2, name: "other" }];
    expect(await Repository.seedFormsRepo("demo")).toBe("");
    expect(fs.existsSync(path.join(local, "deploy.yaml"))).toBe(true);
  });

  test("no local forms : nothing said", async () => {
    expect(await Repository.seedFormsRepo("demo")).toBe("");
  });
});
