// The Audit log page picks a period (a year, a month or a day of the browser's calendar, sent as
// the instants [from, to)), sorts its columns on the server, and downloads every entry its
// filters select as a CSV file. The period and the sort are checked (a 400 otherwise), the sort
// reaches the SQL only through a whitelist with id as the tiebreaker, and the CSV quotes every
// cell and keeps a spreadsheet from running one as a formula.
import { describe, test, expect, beforeEach, vi } from "vitest";
import { EventEmitter } from "events";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// what the database was asked, and the rows the streamed query gives
let queries = [];
let streamRows = [];
// whether the streamed query was let go of : its connection is released then
let released = false;
let oldest = null;
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, vars) => {
      queries.push({ sql, vars });
      if (/COUNT\(\*\)/.test(sql)) return [{ total: 0 }];
      if (/MIN\(created_at\)/.test(sql)) return [{ oldest }];
      return [];
    },
    stream: async function* (sql, vars) {
      queries.push({ sql, vars });
      try {
        for (const row of streamRows) yield row;
      } finally {
        released = true;
      }
    },
  },
}));

const { default: Audit, SORT_COLUMNS } = await import("../src/models/audit.model.js");
const { default: controller, downloadName, validInstant } = await import("../src/controllers/v2/audit.controller.js");
const { csvCell } = await import("../src/lib/csv.js");

/**
 * A response that records its status, headers and what was written.
 *
 * Returns:
 *   object: the response ; statusCode, headers, body (json) and text (written).
 */
function response() {
  const res = new EventEmitter();
  Object.assign(res, { statusCode: 200, headers: {}, body: undefined, text: "", headersSent: false, ended: false });
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.set = (name, value) => {
    res.headers[name] = value;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    res.headersSent = true;
    return res;
  };
  res.write = (chunk) => {
    res.headersSent = true;
    res.text += chunk;
    return true;
  };
  res.end = () => {
    res.ended = true;
  };
  res.destroy = () => {};
  return res;
}

const selectOf = () => queries.find((q) => /SELECT id, created_at/.test(q.sql));

beforeEach(() => {
  queries = [];
  streamRows = [];
  oldest = null;
});

describe("the search", () => {
  const whereOf = (filter) => Audit.where(filter);

  test("each word is in one of the columns, the page saying what it means", () => {
    const meanings = JSON.stringify({ updated: { actions: "runner.update user.update", outcomes: "" }, rte: { actions: "", outcomes: "" } });
    const { where, vars } = whereOf({ search: "updated rte", meanings });
    expect(where).toHaveLength(2);
    expect(where[0]).toContain("action IN (?,?)");
    expect(vars).toEqual(["%updated%", "%updated%", "%updated%", "runner.update", "user.update", "%rte%", "%rte%", "%rte%"]);
    expect(where[1]).not.toContain("action");
  });

  test("a word nobody explained is looked for as it is stored", () => {
    const { where } = whereOf({ search: "login", meanings: "not json" });
    expect(where[0]).toContain("action LIKE ?");
    expect(where[0]).toContain("outcome LIKE ?");
  });

  test("the actions it is not in, who did it when nobody did, an id", () => {
    const { where, vars } = whereOf({ search: "e #42", meanings: JSON.stringify({ e: { actionsExcept: "auth.login", system: true } }) });
    expect(where[0]).toContain("action NOT IN (?)");
    expect(where[0]).toContain("actor IS NULL");
    expect(where[1]).toContain("target = ?");
    expect(vars).toContain("42");
  });

  test("a time on the page's clock, in its format", () => {
    const { where, vars } = whereOf({ search: "27/12/2026", timezone: "Asia/Tokyo", dateFormat: "DD/MM/YYYY" });
    expect(where[0]).toContain("DATE_FORMAT(");
    expect(vars.slice(-4)).toEqual(["Asia/Tokyo", "+09:00", "%d/%m/%Y %H:%i:%s", "%27/12/2026%"]);
    // no such zone or format : UTC, ISO
    expect(whereOf({ search: "04:02", timezone: "x'--", dateFormat: "x" }).vars.slice(-4)).toEqual(["UTC", "+00:00", "%Y-%m-%d %H:%i:%s", "%04:02%"]);
  });

  test("its own % and _ are letters, and nothing typed reaches the statement", () => {
    const { where, vars } = whereOf({ search: "50%_' OR" });
    expect(vars[0]).toBe("%50\\%\\_'%");
    expect(where.join(" ")).not.toContain("50");
    expect(whereOf({ search: "   " }).where).toEqual([]);
  });
});

describe("the period", () => {
  test("is [from, to) on created_at, both as zone-less UTC values", async () => {
    await Audit.find({ from: "2026-10-31T23:00:00.000Z", to: "2026-11-30T23:00:00.000Z" });
    const select = selectOf();
    expect(select.sql).toMatch(/created_at >= \? AND created_at < \?/);
    expect(select.vars.slice(0, 2)).toEqual(["2026-10-31 23:00:00", "2026-11-30 23:00:00"]);
  });

  test("takes ISO dates and date-times, refuses anything else", () => {
    for (const ok of [undefined, "", "2026-11-14", "2026-11-13T23:00:00.000Z", "2026-11-14T00:00:00+01:00"]) {
      expect(validInstant(ok)).toBe(true);
    }
    for (const bad of ["yesterday", "2026-13-45T00:00:00Z", "1731542400000", ["2026-11-14"], "2026-11-14 00:00"]) {
      expect(validInstant(bad)).toBe(false);
    }
  });

  test("a bound that is no ISO date is a 400 and nothing is read", async () => {
    const res = response();
    await controller.findAll({ query: { from: "last week" } }, res);
    expect(res.statusCode).toBe(400);
    expect(typeof res.body.error).toBe("string");
    expect(queries).toHaveLength(0);
  });
});

describe("the sort", () => {
  test("goes through the whitelist, with id the same way as the tiebreaker", async () => {
    await Audit.find({ sort: "actor", dir: "asc" });
    expect(selectOf().sql).toMatch(/ORDER BY actor ASC, id ASC LIMIT/);
    queries = [];
    await Audit.find({ sort: "time", dir: "desc" });
    expect(selectOf().sql).toMatch(/ORDER BY created_at DESC, id DESC LIMIT/);
  });

  test("none is the newest first, as always", async () => {
    await Audit.find({});
    expect(selectOf().sql).toMatch(/ORDER BY created_at DESC, id DESC LIMIT/);
  });

  test("the model never puts an unknown column in the SQL", () => {
    expect(Audit.orderBy("detail; DROP TABLE audit", "asc")).toBe("created_at DESC, id DESC");
    expect(Audit.orderBy("constructor", "asc")).toBe("created_at DESC, id DESC");
    expect(Audit.orderBy("ip", "sideways")).toBe("ip DESC, id DESC");
    expect([...SORT_COLUMNS.keys()]).toEqual(["time", "actor", "action", "target", "outcome", "ip"]);
  });

  test("an unknown column or direction is refused with a 400, not ignored", async () => {
    for (const query of [{ sort: "detail" }, { sort: "__proto__" }, { sort: "time", dir: "up" }, { sort: ["time", "ip"] }]) {
      const res = response();
      await controller.findAll({ query }, res);
      expect(res.statusCode).toBe(400);
    }
    expect(queries).toHaveLength(0);
  });
});

describe("the facets", () => {
  test("give the oldest entry's time, with one MIN query", async () => {
    oldest = new Date("2024-03-05T10:00:00Z");
    const facets = await Audit.facets();
    expect(facets.oldest).toEqual(oldest);
    expect(queries.filter((q) => /MIN\(created_at\)/.test(q.sql))).toHaveLength(1);
  });

  test("nothing recorded, no oldest", async () => {
    expect((await Audit.facets()).oldest).toBe(null);
  });
});

describe("GET /api/v2/audit/download", () => {
  test("a CSV of every entry the filters select, in the order asked", async () => {
    streamRows = [
      {
        id: 2,
        created_at: new Date("2026-11-14T09:30:00Z"),
        actor: "alice",
        action: "credential.update",
        target: 'prod, "main"',
        outcome: "success",
        ip: "10.0.0.1",
        detail: '{"name":"prod"}',
      },
      { id: 1, created_at: new Date("2026-11-14T08:00:00Z"), actor: null, action: "auth.login", target: null, outcome: "failure", ip: null, detail: null },
    ];
    const res = response();
    await controller.download(
      { query: { actor: "alice", outcome: "success", from: "2026-11-13T23:00:00.000Z", to: "2026-11-14T23:00:00.000Z", sort: "target", dir: "asc", period: "2026-11-14" } },
      res
    );
    // the filters and the order : the page's own
    const q = queries[0];
    expect(q.sql).toMatch(/WHERE actor = \? AND outcome = \? AND created_at >= \? AND created_at < \?/);
    expect(q.sql).toMatch(/ORDER BY target ASC, id ASC$/);
    expect(q.sql).not.toMatch(/LIMIT/);
    expect(q.vars).toEqual(["alice", "success", "2026-11-13 23:00:00", "2026-11-14 23:00:00"]);
    // the headers
    expect(res.headers["Content-Type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers["Content-Disposition"]).toBe('attachment; filename="audit-2026-11-14.csv"');
    // the byte order mark, the header row, a line per entry, every cell quoted
    const lines = res.text.split("\r\n");
    expect(lines[0]).toBe('﻿"time","actor","action","target","outcome","ip","detail"');
    expect(lines[1]).toBe('"2026-11-14T09:30:00.000Z","alice","credential.update","prod, ""main""","success","10.0.0.1","{""name"":""prod""}"');
    expect(lines[2]).toBe('"2026-11-14T08:00:00.000Z","","auth.login","","failure","",""');
    expect(res.ended).toBe(true);
  });

  test.each(["while its buffer is full", "between two entries"])("a client that leaves %s ends the reading, its connection released", async (when) => {
    const row = { id: 1, created_at: new Date("2026-11-14T08:00:00Z"), actor: "ann", action: "auth.login", target: null, outcome: "success", ip: null, detail: null };
    streamRows = [row, row, row];
    released = false;
    const res = response();
    const written = res.write;
    let writes = 0;
    res.write = (chunk) => {
      written(chunk);
      // (the header row, then the first entry)
      if (++writes < 2) return true;
      const leave = () => {
        res.destroyed = true;
        res.emit("close");
      };
      if (when === "between two entries") return leave(), true;
      setTimeout(leave, 5);
      return false;
    };
    await controller.download({ query: {} }, res);
    expect(writes).toBe(2);
    expect(released).toBe(true);
    expect(res.listenerCount("close") + res.listenerCount("drain")).toBe(0);
  });

  test("no entry is the header row alone", async () => {
    const res = response();
    await controller.download({ query: {} }, res);
    expect(res.text).toBe('﻿"time","actor","action","target","outcome","ip","detail"\r\n');
    expect(res.headers["Content-Disposition"]).toBe('attachment; filename="audit.csv"');
  });

  test("a period or a sort that is not one is a 400, before any row", async () => {
    let res = response();
    await controller.download({ query: { to: "tomorrow" } }, res);
    expect(res.statusCode).toBe(400);
    res = response();
    await controller.download({ query: { sort: "password" } }, res);
    expect(res.statusCode).toBe(400);
    expect(queries).toHaveLength(0);
  });

  test("a cell a spreadsheet would run as a formula shows as text", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("+1")).toBe("\"'+1\"");
    expect(csvCell("-2+3")).toBe("\"'-2+3\"");
    expect(csvCell("@SUM(A1)")).toBe("\"'@SUM(A1)\"");
    expect(csvCell("plain")).toBe('"plain"');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell(null)).toBe('""');
  });

  test("is named after its period, and only a year, a month or a day names it", () => {
    expect(downloadName("2026")).toBe("audit-2026.csv");
    expect(downloadName("2026-11")).toBe("audit-2026-11.csv");
    expect(downloadName("2026-11-14")).toBe("audit-2026-11-14.csv");
    expect(downloadName(undefined)).toBe("audit.csv");
    expect(downloadName('x"; filename="evil.exe')).toBe("audit.csv");
  });
});
