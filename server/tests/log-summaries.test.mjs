// The figures and the charts of the logs : the server log's entries counted by hour and level from its
// files (a day past read once, today's from where it was left), the audit log's from the database.
import { describe, test, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-log-summaries-"));
process.env.LOG_PATH = dir;
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";
let queries = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, vars) => {
      queries.push({ sql, vars });
      if (/DISTINCT actor/.test(sql)) return [{ users: 3 }];
      if (/GROUP BY hour/.test(sql))
        return [
          { hour: 1, outcome: "success", entries: 4 },
          { hour: 1, outcome: "denied", entries: 1 },
          { hour: 5, outcome: "strange", entries: 2 },
        ];
      return [];
    },
  },
}));

const { default: logConfig } = await import("../config/log.config.js");
const { default: Log } = await import("../src/models/log.model.js");
const { describeAudit, describeLog, hoursOf } = await import("../src/lib/logSummaries.js");
const { entryStart, linesOfHour } = await import("../src/lib/logLines.js");
const { hourToRead } = await import("../src/controllers/v2/log.controller.js");
const { default: controller } = await import("../src/controllers/v2/logSummaries.controller.js");

const fileOf = (day) => path.join(dir, `ansibleforms.${day}.log`);

beforeAll(() => {
  logConfig.path = dir;
  fs.writeFileSync(
    fileOf("2026-11-10") + ".gz",
    zlib.gzipSync("2026-11-10 08:00:00:00 error: Boom\n    at x (y.js:1)\n2026-11-10 08:10:00:10 crit: Worse\n2026-11-10 21:00:00:00 notice: Fine\n"),
  );
  fs.writeFileSync(fileOf("2026-11-11"), "2026-11-11 09:00:00:00 \x1b[33mwarning: Careful\x1b[0m\n2026-11-11 09:01:00:01 deprecated: Old\n");
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the server log", () => {
  test("a line that starts an entry says its hour and its level", () => {
    expect(entryStart("2026-11-10 08:00:00:00 error: Boom")).toEqual({ day: "2026-11-10", hour: 8, level: "error" });
    expect(entryStart('{"time":"2026-11-10T08:00:00.000Z","level":"info","message":"x"}')).toEqual({ day: "2026-11-10", hour: 8, level: "info" });
    expect(entryStart("    at x (y.js:1)")).toBe(null);
    expect(entryStart("{ not json")).toBe(null);
  });

  test("an hour's lines : those of the entries that start in it, the last ones when there are many", async () => {
    const boom = "2026-11-10 08:00:00:00 error: Boom\n    at x (y.js:1)\n2026-11-10 08:10:00:10 crit: Worse\n";
    expect(await linesOfHour(100, "2026-11-10", 8)).toBe(boom);
    expect(await linesOfHour(100, "2026-11-10", 21)).toBe("2026-11-10 21:00:00:00 notice: Fine\n");
    // more than asked after it : the whole day is read
    expect(await linesOfHour(1, "2026-11-10", 8)).toBe("2026-11-10 08:10:00:10 crit: Worse\n");
    expect(await linesOfHour(100, "2026-11-10", 9)).toBe("");
    expect(await linesOfHour(100, "2026-11-09", 9)).toBe(null);
  });

  test("an hour asked : of a single day, 0 to 23", () => {
    const day = { from: "2026-11-10", to: "2026-11-10" };
    expect(hourToRead({}, day)).toBe(undefined);
    expect(hourToRead({ hour: "8" }, day)).toBe(8);
    for (const wrong of ["24", "x", "-1", ["8"]]) expect(hourToRead({ hour: wrong }, day)).toBe(null);
    expect(hourToRead({ hour: "8" }, { from: "2026-11-10", to: "" })).toBe(null);
    expect(hourToRead({ hour: "8" }, undefined)).toBe(null);
  });

  test("its entries by hour, the days asked only", async () => {
    const none = { errors: 0, warnings: 0, deprecated: 0, others: 0 };
    const all = await describeLog("2026-11-01");
    expect(all.since).toBe("2026-11-10T00:00");
    expect(all.hours).toEqual([
      { ...none, at: "2026-11-10T08:00", errors: 2 },
      { ...none, at: "2026-11-10T21:00", others: 1 },
      { ...none, at: "2026-11-11T09:00", warnings: 1, deprecated: 1 },
    ]);
    // up to a moment : the hour it is in too
    expect((await describeLog("2026-11-01", "2026-11-10T08:30")).hours).toHaveLength(1);
    expect((await describeLog("2026-11-01", "2026-11-10T08:00")).hours).toHaveLength(0);
    expect((await describeLog("2026-11-11")).hours).toHaveLength(1);
  });

  test("what is written since is added, a line still being written once it is whole", async () => {
    const file = fileOf("2026-11-11");
    fs.appendFileSync(file, "2026-11-11 10:00:00:00 err");
    expect((await hoursOf(file)).has("2026-11-11T10:00")).toBe(false);
    fs.appendFileSync(file, "or: Late\n");
    const hours = await hoursOf(file);
    expect(hours.get("2026-11-11T10:00").errors).toBe(1);
    expect(hours.get("2026-11-11T09:00")).toMatchObject({ warnings: 1, deprecated: 1 });
  });

  test("a day past is not read again while it is the same", async () => {
    const days = ["2026-11-10"];
    const first = await Log.findAcross(5, days);
    const read = vi.spyOn(Log, "find");
    expect(await Log.findAcross(5, days)).toBe(first);
    expect(await Log.findAcross(1, days)).toBe("2026-11-10 21:00:00:00 notice: Fine\n");
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  test("a time that is none is refused", async () => {
    for (const query of [{}, { from: "2026-02-30T00:00" }, { from: "2026-11-10T00:00", to: "x" }, { from: ["2026-11-10T00:00"] }]) {
      const res = { status: vi.fn(() => res), json: vi.fn(() => res) };
      await controller.log({ query }, res);
      expect(res.status).toHaveBeenCalledWith(400);
    }
  });
});

describe("the audit log", () => {
  test("its entries by hour and outcome, one nobody knows never a success", async () => {
    const from = new Date(Date.now() - 86400000).toISOString();
    const { hours, users } = await describeAudit({}, from);
    expect(users).toBe(3);
    expect(hours).toEqual([
      { at: new Date(Date.parse(from) + 3600000).toISOString(), success: 4, failure: 0, denied: 1 },
      { at: new Date(Date.parse(from) + 5 * 3600000).toISOString(), success: 0, failure: 2, denied: 0 },
    ]);
  });
});
