// The days of the server log : its files turn at the server's midnight, its lines say the time in LOG_TZ.
// An entry is of the day its own time says, whichever file holds it ; and an export holds each entry
// once, however much is written while it is read.
import { describe, test, expect, beforeEach, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-log-days-"));
process.env.LOG_PATH = dir;
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";
const { default: logConfig } = await import("../config/log.config.js");
const { default: Log } = await import("../src/models/log.model.js");
const { allOf, pageOf, readQuery } = await import("../src/lib/logEntries.js");
const { describeLog } = await import("../src/lib/logSummaries.js");

const fileOf = (day) => path.join(dir, `ansibleforms.${day}.log`);
const two = (n) => String(n).padStart(2, "0");
// the server's own zone, in hours from UTC on those days, whatever the machine's is ; a LOG_TZ some hours
// from it (Etc/GMT-3 is three hours ahead of UTC)
const local = Math.round(-new Date(2026, 10, 10).getTimezoneOffset() / 60);
const zoneFrom = (hours) => {
  const offset = local + hours;
  return offset === 0 ? "UTC" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
};
const page = async (query) => pageOf(readQuery(query), { from: query.from || "", to: query.to || "" }, query.hour, { limit: "100" });
const messages = async (query) => (await page(query)).records.map((r) => r.message);

beforeEach(() => {
  for (const name of fs.readdirSync(dir)) if (/2026-1/.test(name)) fs.rmSync(path.join(dir, name));
  logConfig.path = dir;
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the log's zone behind the server's", () => {
  // the file of the 11th opens at the server's midnight, 19:00 of the 10th on the log's clock
  beforeEach(() => {
    logConfig.tz = zoneFrom(-5);
  });
  test.runIf(local >= -5)("the end of a day is in the file after its own", async () => {
    fs.writeFileSync(fileOf("2026-11-10") + ".gz", zlib.gzipSync("2026-11-09 23:00:00:00 error: Ninth\n2026-11-10 09:00:00:00 info: Morning\n"));
    fs.writeFileSync(fileOf("2026-11-11"), "2026-11-10 19:30:00:00 error: Evening\n2026-11-11 08:00:00:00 info: Next\n");
    expect(Log.daysOf("2026-11-11")).toEqual({ first: "2026-11-10", last: "2026-11-11" });
    const tenth = { from: "2026-11-10", to: "2026-11-10" };
    expect(await messages(tenth)).toEqual(["Evening", "Morning"]);
    expect(await messages({ ...tenth, sort: "time", dir: "asc" })).toEqual(["Morning", "Evening"]);
    expect(await messages({ ...tenth, hour: 19 })).toEqual(["Evening"]);
    expect(await messages({ ...tenth, search: "e" })).toEqual(["Evening"]);
    expect(await messages({ from: "2026-11-11", to: "2026-11-11" })).toEqual(["Next"]);
    // the levels of the day alone, and what comes after it is no newer entry of it
    expect((await page(tenth)).levels).toEqual(["error", "info"]);
    expect((await page({ from: "2026-11-11", to: "2026-11-11" })).levels).toEqual(["info"]);
    // the chart : by the same days
    const chart = async (from, to) => (await describeLog(from, to)).hours.map((h) => h.at);
    expect(await chart("2026-11-10", "2026-11-11T00:00")).toEqual(["2026-11-10T09:00", "2026-11-10T19:00"]);
    expect(await chart("2026-11-11")).toEqual(["2026-11-11T08:00"]);
  });

  test.runIf(local >= -5)("an hour in two files is one of the chart, a day followed goes on in the next file", async () => {
    fs.writeFileSync(fileOf("2026-11-10"), "2026-11-10 18:59:00:00 info: Before\n");
    const tenth = { from: "2026-11-10", to: "2026-11-10" };
    const { until } = await page(tenth);
    fs.writeFileSync(fileOf("2026-11-11"), "2026-11-10 19:00:01:00 info: After\n2026-11-11 00:00:01:00 info: Next\n");
    expect(await messages(tenth)).toEqual(["After", "Before"]);
    expect(await page({ ...tenth, until })).toMatchObject({ total: 1, newer: 1 });
  });
});

describe("the log's zone ahead of the server's", () => {
  test.runIf(local <= 8)("the start of a day is in the file before its own", async () => {
    logConfig.tz = zoneFrom(5);
    fs.writeFileSync(fileOf("2026-11-10"), "2026-11-10 09:00:00:00 info: Tenth\n2026-11-11 00:30:00:00 warning: Early\n");
    expect(await messages({ from: "2026-11-11" })).toEqual(["Early"]);
    expect(await messages({ to: "2026-11-10" })).toEqual(["Tenth"]);
    expect((await describeLog("2026-11-11")).hours).toMatchObject([{ at: "2026-11-11T00:00", warnings: 1 }]);
  });
});

describe("the same zone", () => {
  test("a day is its file, only it is read ; an entry stamped as the day turned stays in it", async () => {
    logConfig.tz = zoneFrom(0);
    fs.writeFileSync(fileOf("2026-11-10"), "2026-11-10 09:00:00:00 info: Tenth\n");
    fs.writeFileSync(fileOf("2026-11-11"), "2026-11-10 23:59:59:999 info: Turned\n2026-11-11 09:00:00:00 info: Eleventh\n");
    expect(await Log.filesOf("2026-11-11", "2026-11-11")).toEqual(["2026-11-11"]);
    expect(await messages({ from: "2026-11-11", to: "2026-11-11" })).toEqual(["Eleventh", "Turned"]);
    expect(await messages({ from: "2026-11-10", to: "2026-11-10" })).toEqual(["Tenth"]);
  });
});

describe("the export of a log being written", () => {
  // more than one reading of them takes (DOWNLOAD_BATCH)
  const COUNT = 25000;
  const line = (i) => `2026-11-10 0${Math.floor(i / 10000)}:${two(Math.floor(i / 60) % 60)}:${two(i % 60)}:00 ${i % 2 ? "info" : "error"}: Entry ${i}\n`;
  const lines = Array.from({ length: COUNT }, (_, i) => line(i)).join("");

  test.each([{}, { sort: "level" }, { sort: "time", dir: "asc" }])("each entry once, none left out : %o", async (query) => {
    logConfig.tz = zoneFrom(0);
    fs.writeFileSync(fileOf("2026-11-10"), lines);
    const ids = new Set();
    let read = 0;
    for await (const { id, message } of allOf(readQuery(query), { from: "", to: "2026-11-10" }, undefined)) {
      ids.add(id);
      expect(message.startsWith("Entry")).toBe(true);
      // more of it is written all along
      if (read++ % 10000 === 0) fs.appendFileSync(fileOf("2026-11-10"), "2026-11-10 09:00:00:00 error: Later\n".repeat(1000));
    }
    expect(read).toBe(COUNT);
    expect(ids.size).toBe(COUNT);
  }, 60000);

  test("goes on when the day is zipped while it is read", async () => {
    logConfig.tz = zoneFrom(0);
    fs.writeFileSync(fileOf("2026-11-10"), lines);
    let read = 0;
    for await (const { message } of allOf(readQuery({}), { from: "", to: "2026-11-10" }, undefined)) {
      expect(message).toBe(`Entry ${COUNT - 1 - read}`);
      if (read++ === 0) {
        fs.writeFileSync(fileOf("2026-11-10") + ".gz", zlib.gzipSync(lines));
        fs.rmSync(fileOf("2026-11-10"));
      }
    }
    expect(read).toBe(COUNT);
  }, 60000);
});
