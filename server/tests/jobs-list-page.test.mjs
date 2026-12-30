// The jobs list a page at a time (lib/jobsQuery.js, Job.listPage) : what a request asks becomes SQL whose
// values are never in its text, only over the jobs the caller sees, and what can be ticked follows the
// rules of deleting and resuming a job.
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const sent = [];
let total = 0;
let rows = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params = []) => {
      sent.push({ sql, params });
      if (/AS total/.test(sql)) return [{ total, selectable: 1 }];
      if (/AS value FROM/.test(sql)) return [{ id: 7, value: null }];
      if (/AS place/.test(sql)) return [{ place: 23 }];
      if (/GROUP BY status/.test(sql)) return [{ status: "failed", count: "3" }, { status: null, count: 1 }];
      if (/parent_id IN/.test(sql)) return [{ id: 8, parent_id: 7 }];
      return rows;
    },
  },
}));

const { default: Job } = await import("../src/models/job.model.js");
const { readJobsQuery, jobsWhere, jobsOrder } = await import("../src/lib/jobsQuery.js");

const admin = { username: "admin", type: "local", roles: ["admin"], options: {} };
const bob = { username: "bob", type: "ldap", roles: ["dev"], options: {} };
// each ? has its value
const holes = ({ sql, params, vars }) => [sql.split("?").length - 1, (params || vars).length];
const complete = (part) => expect(holes(part)[0]).toBe(holes(part)[1]);

beforeEach(() => {
  sent.length = 0;
  total = 0;
  rows = [];
});

describe("the question", () => {
  test("an unknown sort, direction or filters that are no object are none", () => {
    expect(readJobsQuery({ sort: "id; DROP TABLE jobs" })).toBeNull();
    expect(readJobsQuery({ sort: "constructor" })).toBeNull();
    expect(readJobsQuery({ dir: "up" })).toBeNull();
    expect(readJobsQuery({ filters: "[1]" })).toBeNull();
    expect(readJobsQuery({ filters: "{" })).toBeNull();
    expect(readJobsQuery({ sort: "duration", dir: "desc", filters: '{"nope":{"text":"x"}}' })).toMatchObject({ dir: "DESC" });
  });

  test("what is typed is a value, never SQL, its % and _ taken as they are", () => {
    const evil = "50%' OR 1=1 --";
    const ask = readJobsQuery({
      search: evil,
      columns: "id,form,job_type,start,end,duration,status,user,evil",
      statuses: "failed",
      status: evil,
      filters: JSON.stringify({ form: { hidden: [evil], text: evil }, id: { from: evil, to: "9" }, start: { from: evil }, duration: { from: "2" } }),
    });
    const where = jobsWhere(ask);
    expect(where.sql).not.toContain("1=1 --");
    expect(where.vars).toContain("%50\\%' OR 1=1 --%");
    // a bound that is no number, a day that is none : left out
    expect(where.vars).toContain(9);
    // minutes, in seconds
    expect(where.vars).toContain(120);
    complete(where);
  });

  test("a text is searched as utf8mb4, so an emoji does not fail", () => {
    const filters = JSON.stringify({ form: { text: "😀" } });
    const { sql } = jobsWhere(readJobsQuery({ search: "😀", columns: "form,user,job_type", filters }));
    // the steps' number is a text of its own ; every column's side is converted
    for (const [, before] of sql.matchAll(/(.{14}) LIKE \?/g)) expect(before).toMatch(/USING utf8mb4\)$|AS CHAR\)$/);
    expect(sql.match(/USING utf8mb4\) LIKE \?/g)).toHaveLength(5);
  });

  test("a bound too big once in seconds stays a number", () => {
    const { vars } = jobsWhere(readJobsQuery({ filters: '{"duration":{"from":"1e308","to":"-1e308"}}' }));
    expect(vars.filter((v) => typeof v === "number")).toEqual([Number.MAX_VALUE, -Number.MAX_VALUE]);
  });

  test("every column sorts, the newest first among equals", () => {
    for (const sort of ["form", "job_type", "start", "end", "duration", "status", "user"]) {
      const order = jobsOrder(readJobsQuery({ sort, dir: "asc" }));
      expect(order.sql, sort).toMatch(/ ASC, id DESC$/);
      complete(order);
    }
    expect(jobsOrder(readJobsQuery({})).sql).toBe("id DESC");
  });
});

describe("a page of the list", () => {
  test("only the jobs the caller sees, their steps too ; what they may tick by the rules of deleting", async () => {
    total = 2;
    rows = [{ id: 7, job_type: "multistep", status: "success" }];
    const page = await Job.listPage(bob, { search: "x", columns: "form", limit: "10" });
    expect(page).toMatchObject({ total: 2, selectable: 1, limit: 10, offset: 0, records: [{ id: 7 }], steps: [{ id: 8 }] });
    const reads = sent.filter((s) => /AnsibleForms\.`jobs`/.test(s.sql));
    expect(reads).toHaveLength(3);
    for (const read of reads) {
      expect(read.sql).toMatch(/user=\? AND user_type=\?/);
      expect(read.params).toContain("bob");
      complete(read);
    }
    // not one waiting for approval, nor one running
    expect(reads[0].sql).toMatch(/status NOT IN \('approve','running'\)/);
  });

  test("an admin : everyone's, a running one too ; without allowJobDeletion only the paused ones", async () => {
    await Job.listPage(admin, {});
    expect(sent[0].sql).toMatch(/status<>'approve'/);
    expect(sent[0].params).not.toContain("admin");
    sent.length = 0;
    await Job.listPage({ ...admin, options: { allowJobDeletion: false } }, {});
    expect(sent[0].sql).toMatch(/SUM\(\(1=1 AND \(status='paused'\)\)\)/);
  });

  test("an offset past the end gives the last page ; a job looked for, the page that holds it", async () => {
    total = 45;
    expect((await Job.listPage(admin, { limit: "20", offset: "999" })).offset).toBe(40);
    expect((await Job.listPage(admin, { limit: "10", find: "8", sort: "end", dir: "asc" })).offset).toBe(20);
    for (const read of sent) complete(read);
  });

  test("limit is bounded, a question that is none is refused", async () => {
    total = 1;
    expect((await Job.listPage(admin, { limit: "100000" })).limit).toBe(500);
    await expect(Job.listPage(admin, { sort: "x" })).rejects.toMatchObject({ name: "BadRequestError" });
    await expect(Job.listValues(admin, "extravars", {})).rejects.toMatchObject({ name: "BadRequestError" });
  });
});

describe("what goes with the list", () => {
  test("a column's values leave its own filter aside", async () => {
    const filters = JSON.stringify({ form: { hidden: ["Deploy"] }, user: { hidden: ["eve (local)"] } });
    await Job.listValues(admin, "form", { filters });
    expect(sent[0].params.flat()).toContain("eve (local)");
    expect(sent[0].params.flat()).not.toContain("Deploy");
    complete(sent[0]);
  });

  test("Select all reads only what decides what can be done", async () => {
    await Job.listSelectable(bob, { status: "failed" });
    expect(sent.find((s) => /AnsibleForms\.`jobs`/.test(s.sql)).sql).toMatch(/^SELECT id,form,status,user,user_type,job_type FROM/);
  });

  test("the counts by status, of the main jobs", async () => {
    expect(await Job.countByStatus(admin)).toEqual({ failed: 3 });
    expect(sent[0].sql).toMatch(/parent_id IS NULL/);
  });
});
