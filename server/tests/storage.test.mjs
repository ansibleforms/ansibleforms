// The persistent folders and what they hold (lib/storage.js)
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describeStorage, measureFolder, persistentFolders } from "../src/lib/storage.js";

let dir;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "af-storage-"));
  for (const d of ["data/forms/sub", "data/.hidden", "data/logs", "else/forms"]) await fs.mkdir(path.join(dir, d), { recursive: true });
  await fs.writeFile(path.join(dir, "data/config.yaml"), "a");
  await fs.writeFile(path.join(dir, "data/forms/a.yaml"), "x".repeat(5000));
  await fs.writeFile(path.join(dir, "data/forms/sub/b.yaml"), "x");
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe("the persistent folders", () => {
  it("those of the data folder, then the configured ones elsewhere", async () => {
    const at = (p) => path.join(dir, p);
    const found = await persistentFolders(at("data"), [at("data/logs"), at("data/forms/sub"), at("else/forms"), at("missing")]);
    expect(found.map((f) => path.relative(dir, f.path))).toEqual(["data/forms", "data/logs", "else/forms"]);
    expect(await persistentFolders(at("missing"), [])).toEqual([]);
  });

  it("come with the disk the app writes to, also when kept", async () => {
    for (const read of [await describeStorage(true), await describeStorage()]) {
      expect(read.disk.usedBytes + read.disk.freeBytes).toBe(read.disk.totalBytes);
      expect(Array.isArray(read.folders)).toBe(true);
    }
  });

  it("are measured whole, a link not followed", async () => {
    await fs.symlink(path.join(dir, "data"), path.join(dir, "data/forms/loop"));
    const forms = await measureFolder(path.join(dir, "data/forms"));
    expect(forms.files).toBe(3);
    expect(forms.bytes).toBeGreaterThanOrEqual(5000);
    expect(forms.partial).toBe(false);
    expect(Date.parse(forms.changedAt)).toBeGreaterThan(Date.now() - 60000);
    expect(await measureFolder(path.join(dir, "data/logs"))).toEqual({ bytes: 0, files: 0, changedAt: null, partial: false });
  });
});
