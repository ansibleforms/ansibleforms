// The server log's entries, a page at a time over every day kept (lib/logEntries.js) : found by what the
// page shows of them, by level and in order, today's file read on from where it was left, and the
// pages the same while newer entries are written.
import { describe, test, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-log-entries-"));
process.env.LOG_PATH = dir;
const { default: logConfig } = await import("../config/log.config.js");
const { default: controller } = await import("../src/controllers/v2/log.controller.js");
const { describeEntry, readFile } = await import("../src/lib/logEntries.js");

const fileOf = (day) => path.join(dir, `ansibleforms.${day}.log`);
const two = (n) => String(n).padStart(2, "0");
const ID = "f69f02be-1c55-4a51-9a5e-0c2d8f0a1b2c";
// 90 entries of a zipped day, one in three a warning, then two of the day after
const old = Array.from({ length: 90 }, (_, i) => `2026-11-10 08:${two(Math.floor(i / 60))}:${two(i % 60)}:00 ${i % 3 ? "notice" : "warning"}: Entry ${i}`);

/**
 * Asks a page of the entries.
 *
 * Args:
 *   query (object): the query, each value a text.
 *
 * Returns:
 *   Promise<object>: the answer, or its status when it is refused.
 */
async function ask(query = {}) {
  let status = 200;
  let body;
  const res = { status: (code) => ((status = code), res), json: (data) => ((body = data), res), set: () => res };
  // (the logger of the tests writes today's file in the same folder)
  await controller.entries({ query: { to: "2026-11-30", ...query } }, res);
  return status === 200 ? body : status;
}
const messages = async (query) => (await ask(query)).records.map((r) => r.message);

beforeAll(() => {
  logConfig.path = dir;
  logConfig.tz = "UTC";
  fs.writeFileSync(fileOf("2026-11-10") + ".gz", zlib.gzipSync(`the end of an entry cut\n${old.join("\n")}\n`));
  fs.writeFileSync(
    fileOf("2026-11-11"),
    `2026-11-11 09:00:00:00 \x1b[31merror: Boom\n    at a (b.js:1)\n\nerror: not a start [req ${ID}]\x1b[0m\n` +
      `{"time":"2026-11-11T10:30:00.000Z","level":"info","message":"Say \\"hi\\"\\nTwo","requestId":"abc"}\n`,
  );
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("an entry", () => {
  test("has its time, its level, all of its message and its request, in both formats", async () => {
    const { records, total, levels } = await ask({ limit: "3" });
    expect(total).toBe(92);
    expect(levels).toEqual(["error", "warning", "notice", "info"]);
    expect(records[0]).toMatchObject({ time: "2026-11-11T10:30:00.000Z", level: "info", message: 'Say "hi"\nTwo', request: "abc" });
    expect(records[1]).toMatchObject({ time: "2026-11-11T09:00:00.000Z", level: "error", request: ID });
    expect(records[1].message).toBe("Boom\n    at a (b.js:1)\n\nerror: not a start");
    expect(records[2].message).toBe("Entry 89");
    expect(new Set(records.map((r) => r.id)).size).toBe(3);
  });

  test("its time is the log's clock (LOG_TZ)", () => {
    logConfig.tz = "Europe/Madrid";
    expect(describeEntry({ level: "info", lines: ["2026-11-11 09:00:00:00 info: x"] }).time).toBe("2026-11-11T08:00:00.000Z");
    logConfig.tz = "UTC";
  });
});

describe("a page", () => {
  test("goes over the days, past the end gives the last one", async () => {
    expect(await messages({ limit: "2", offset: "1" })).toEqual([expect.stringMatching(/^Boom/), "Entry 89"]);
    expect(await messages({ limit: "20", offset: "85" })).toEqual(["Entry 6", "Entry 5", "Entry 4", "Entry 3", "Entry 2", "Entry 1", "Entry 0"]);
    expect((await ask({ limit: "20", offset: "999" })).offset).toBe(80);
    expect((await ask({ limit: "100000" })).limit).toBe(500);
  });

  test("sorts by time and by severity, the newest first among equals", async () => {
    expect(await messages({ sort: "time", dir: "asc", limit: "2" })).toEqual(["Entry 0", "Entry 1"]);
    expect(await messages({ sort: "level", dir: "desc", limit: "3" })).toEqual([expect.stringMatching(/^Boom/), "Entry 87", "Entry 84"]);
    expect(await messages({ sort: "level", dir: "asc", limit: "2" })).toEqual([expect.stringMatching(/^Say/), "Entry 89"]);
  });

  test("leaves levels out, of the days and the hour asked", async () => {
    const page = await ask({ hidden: "notice,info", limit: "2" });
    expect(page.total).toBe(31);
    // still offered
    expect(page.levels).toContain("notice");
    const day = { from: "2026-11-11", to: "2026-11-11" };
    expect((await ask(day)).total).toBe(2);
    expect(await messages({ ...day, hour: "9" })).toEqual([expect.stringMatching(/^Boom/)]);
    expect((await ask({ from: "2026-11-20" })).records).toEqual([]);
  });

  test("refuses what is no day, hour, order or end", async () => {
    for (const query of [{ from: "x" }, { hour: "9" }, { sort: "message" }, { dir: "up" }, { until: "yesterday" }, { until: ["2026-11-11_1"] }])
      expect(await ask(query), JSON.stringify(query)).toBe(400);
  });

  test("says what the server log can be sorted on, not the audit log's columns", async () => {
    for (const query of [{ sort: "actor" }, { dir: "up" }, { until: "yesterday" }]) {
      let body;
      const res = { status: () => res, json: (data) => ((body = data), res), set: () => res };
      await controller.entries({ query: { to: "2026-11-30", ...query } }, res);
      expect(JSON.stringify(body), JSON.stringify(query)).toContain("Sort on time or level");
    }
  });
});

describe("the search", () => {
  test("in all of an entry's lines, any case, its signs as they are", async () => {
    expect((await ask({ search: "B.JS:1" })).total).toBe(1);
    expect((await ask({ search: ID })).total).toBe(1);
    expect((await ask({ search: 'say "hi"' })).total).toBe(1);
    expect((await ask({ search: "entry 8" })).total).toBe(11);
    expect((await ask({ search: ".*" })).total).toBe(0);
  });

  test("the time as the page shows it, and the level in the user's language", async () => {
    const query = { timezone: "Europe/Madrid", dateFormat: "DD/MM/YYYY" };
    expect(await messages({ ...query, search: "11/11/2026 10:00:00" })).toEqual([expect.stringMatching(/^Boom/)]);
    expect(await messages({ ...query, search: "11/11/2026 11:30" })).toEqual([expect.stringMatching(/^Say/)]);
    expect((await ask({ search: "aviso", levels: "warning" })).total).toBe(30);
  });
});

describe("the log goes on", () => {
  test("what is written since is added, a last entry that got more lines once", async () => {
    const day = "2026-11-12";
    const file = fileOf(day);
    fs.writeFileSync(file, "2026-11-12 09:00:00:00 error: First\n");
    const first = await ask({ from: day });
    expect(first).toMatchObject({ total: 1, newer: 0 });
    fs.appendFileSync(file, "    a line of it\n2026-11-12 09:00:01:00 error: Sec");
    expect((await ask({ from: day })).records.map((r) => r.message)).toEqual(["First\n    a line of it"]);
    fs.appendFileSync(file, "ond\n2026-11-12 09:00:02:00 debug: Third\n");
    expect(await messages({ from: day })).toEqual(["Third", "Second", "First\n    a line of it"]);
    expect(await messages({ from: day, search: "a line" })).toHaveLength(1);
    // as it was : the newer ones are counted, those of a hidden level not
    const same = await ask({ from: day, until: first.until });
    expect(same).toMatchObject({ total: 1, newer: 2, until: first.until });
    expect(same.records).toHaveLength(1);
    expect((await ask({ from: day, until: first.until, hidden: "debug" })).newer).toBe(1);
    // and those of a day after it
    fs.writeFileSync(fileOf("2026-11-13"), "2026-11-13 00:00:00:00 error: Tomorrow\n");
    expect((await ask({ from: day, until: first.until })).newer).toBe(3);
  });

  test("a file is read through once, then only what is new", async () => {
    const file = fileOf("2026-11-11");
    await readFile(file);
    const open = vi.spyOn(fs, "createReadStream");
    await readFile(file);
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });
});

test("the download : every entry asked, in the order asked, a formula as text", async () => {
  const written = [];
  const res = {
    headersSent: false,
    status: () => res,
    set: () => res,
    write: (text) => ((res.headersSent = true), written.push(text), true),
    end: () => {},
  };
  fs.writeFileSync(fileOf("2026-11-14"), "2026-11-14 00:00:00:00 info: =1+1\n2026-11-14 00:00:01:00 info: a \"b\"\n");
  await controller.downloadEntries({ query: { from: "2026-11-14", to: "2026-11-14", sort: "time", dir: "asc" } }, res);
  expect(written.join("").split("\r\n")).toEqual([
    '\ufeff"time","level","message","request"',
    `"2026-11-14T00:00:00.000Z","info","'=1+1",""`,
    '"2026-11-14T00:00:01.000Z","info","a ""b""",""',
    "",
  ]);
});
