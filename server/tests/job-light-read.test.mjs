// A job's page read the job with its whole output before it drew anything : a big output kept
// its title, its buttons and its facts waiting. GET /api/v2/job/:id?output=false (or 0) answers
// the job without its output, the same fields and the same rights otherwise, so the page draws
// them at once and its full read brings the output after.
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ------------------------------------------------------------------
// the database : the job's row for whom may read it, its output lines
// ------------------------------------------------------------------
const queries = [];
// the row a read finds (none : the caller may not read the job)
let row = null;
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      queries.push({ sql, params });
      if (/^SELECT id FROM AnsibleForms\.`jobs` WHERE id = \?$/.test(sql)) return [{ id: params[0] }];
      if (/FROM AnsibleForms\.jobs j/.test(sql)) return row ? [{ ...row }] : [];
      if (/FROM AnsibleForms\.`job_output`/.test(sql)) {
        return [{ output: "PLAY [all]", timestamp: "", output_type: "stdout" }];
      }
      return [];
    },
  },
}));

const { default: Job } = await import("../src/models/job.model.js");

const admin = { username: "admin", type: "local", roles: ["admin"], options: {} };
const other = { username: "x", type: "local", roles: ["public"], options: {} };
const graph = { id: 3, name: "deploy", nodes: [{ id: 1 }] };

beforeEach(() => {
  queries.length = 0;
  row = {
    id: 7,
    form: "f",
    status: "success",
    job_type: "workflow",
    extravars: "{}",
    awx_artifacts: "{}",
    awx_workflow: JSON.stringify(graph),
    job_log: null,
  };
});

// ------------------------------------------------------------------
// the model : Job.findById without its output
// ------------------------------------------------------------------
describe("Job.findById without its output", () => {
  test("the full read reads the output", async () => {
    const job = await Job.findById(admin, 7, false);
    expect(queries.some((q) => /job_output`/.test(q.sql) && /ORDER BY/.test(q.sql))).toBe(true);
    expect(job.output).toContain("PLAY [all]");
  });

  test("the light read : no output read, no output field, the rest the same (its graph too)", async () => {
    const job = await Job.findById(admin, 7, false, false, false);
    expect(queries.some((q) => /job_output`/.test(q.sql) && /ORDER BY/.test(q.sql))).toBe(false);
    expect("output" in job).toBe(false);
    expect(job.status).toBe("success");
    expect(job.awx_workflow).toEqual(graph);
    expect(job.job_log).toBeNull();
  });

  test("the light read keeps the rights : someone who may not read the job, 403", async () => {
    row = null;
    await expect(Job.findById(other, 7, false, false, false)).rejects.toThrow(/do not have access/);
  });
});

// ------------------------------------------------------------------
// the controller : ?output=false or 0
// ------------------------------------------------------------------
describe("GET /api/v2/job/:id?output=", () => {
  const user = { user: admin };
  function res() {
    return { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  }
  // what the controller asked the model for
  async function readWith(query) {
    const spy = vi.spyOn(Job, "findById").mockResolvedValue({ id: 7, status: "running", extravars: "{}", subjobs: "" });
    const { default: controller } = await import("../src/controllers/v2/job.controller.js");
    const r = res();
    await controller.getJob({ params: { id: 7 }, query, user }, r);
    const withOutput = spy.mock.calls[0][4];
    spy.mockRestore();
    return { withOutput, code: r.code };
  }

  test("none, true, or anything else : with the output", async () => {
    expect((await readWith({})).withOutput).toBe(true);
    expect((await readWith({ output: "true" })).withOutput).toBe(true);
    expect((await readWith({ output: "1" })).withOutput).toBe(true);
  });

  test("false or 0 : without it", async () => {
    expect(await readWith({ output: "false" })).toEqual({ withOutput: false, code: 200 });
    expect((await readWith({ output: "0" })).withOutput).toBe(false);
    expect((await readWith({ output: "FALSE" })).withOutput).toBe(false);
  });

  test("the light read refused as the full one : 403", async () => {
    const denied = Object.assign(new Error("You do not have access to job 7"), { name: "AccessDeniedError" });
    const spy = vi.spyOn(Job, "findById").mockRejectedValue(denied);
    const { default: controller } = await import("../src/controllers/v2/job.controller.js");
    const r = res();
    await controller.getJob({ params: { id: 7 }, query: { output: "0" }, user }, r);
    expect(r.code).toBe(403);
    spy.mockRestore();
  });
});
