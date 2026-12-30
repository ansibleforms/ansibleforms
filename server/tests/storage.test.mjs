// The persistent folders and what they hold (lib/storage.js)
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import appConfig from "./__mocks__/app.config.js";
import os from "node:os";
import path from "node:path";

const db = vi.hoisted(() => ({ do: vi.fn(async () => []) }));
vi.mock("../src/models/db.model.js", () => ({ default: db }));
const { describeStorage, measureFolder, persistentFolders, startDiskHistory } = await import("../src/lib/storage.js");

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

  it("one inside another counts once, whichever comes first ; one that holds the data folder is not listed", async () => {
    const at = (p) => path.join(dir, p);
    const paths = async (others) => (await persistentFolders(at("data"), others.map(at))).map((f) => path.relative(dir, f.path));
    expect(await paths(["else/forms", "else"])).toEqual(["data/forms", "data/logs", "else"]);
    expect(await paths(["data", "."])).toEqual(["data/forms", "data/logs"]);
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

describe("the disk, day by day", () => {
  it("is kept every hour as the day's row, with the folders, and again soon after a failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      db.do.mockClear();
      startDiskHistory();
      // once per process
      startDiskHistory();
      expect(db.do).not.toHaveBeenCalled();
      // the disk is kept, the folders not
      db.do.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("gone"));
      vi.advanceTimersByTime(60 * 1000);
      await vi.waitFor(() => expect(db.do).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
      const [[insert, values]] = db.do.mock.calls;
      expect(insert).toContain("`disk_usage`");
      expect(insert).toContain("ON DUPLICATE KEY UPDATE");
      expect(values[0]).toBeGreaterThan(values[1]);
      expect(values.slice(2)).toEqual(values.slice(0, 2));
      // a minute later, all of it, the old days removed
      vi.advanceTimersByTime(60 * 1000);
      await vi.waitFor(() => expect(db.do).toHaveBeenCalledTimes(6));
      const [sql, [folders]] = db.do.mock.calls[3];
      expect(sql).toContain("`folder_usage`");
      expect(JSON.parse(folders)).toEqual((await describeStorage()).folders);
      for (const [remove, keep] of db.do.mock.calls.slice(4, 6)) {
        expect(remove).toContain("DELETE");
        expect(keep).toEqual([90]);
      }
      // the observability switched off : nothing kept ; on again, a minute later
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
      db.do.mockClear();
      appConfig.showObservability = false;
      vi.advanceTimersByTime(60 * 60 * 1000);
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
      expect(db.do).not.toHaveBeenCalled();
      appConfig.showObservability = true;
      vi.advanceTimersByTime(60 * 1000);
      await vi.waitFor(() => expect(db.do).toHaveBeenCalledTimes(2));
    } finally {
      appConfig.showObservability = true;
      vi.useRealTimers();
    }
  });

  it("comes with the page's data, none when it cannot be read", async () => {
    db.do.mockResolvedValueOnce([{ day: "2026-12-26", total_bytes: "1000", used_bytes: "300", folders: '[{"name":"logs","bytes":5}]' }, { day: "2026-12-27", total_bytes: 1000, used_bytes: 310, folders: null }]);
    expect((await describeStorage()).history).toEqual([
      { day: "2026-12-26", totalBytes: 1000, usedBytes: 300, folders: [{ name: "logs", bytes: 5 }] },
      { day: "2026-12-27", totalBytes: 1000, usedBytes: 310, folders: [] },
    ]);
    db.do.mockRejectedValueOnce(new Error("gone"));
    const read = await describeStorage();
    expect(read.history).toEqual([]);
    expect(read.disk.totalBytes).toBeGreaterThan(0);
  });
});
