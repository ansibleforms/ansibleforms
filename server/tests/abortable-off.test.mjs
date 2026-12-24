// The jobs of a form with abortable: false. It hid the Abort button of the form's own page only :
// the job's page, the jobs list and the API still aborted the job. Now only an admin may abort it :
// the server refuses anyone else, and marks the job (abortable: false) so no page offers Abort.
// What the app aborts itself goes on working.
import { describe, test, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, "..", p), "utf8");

// the jobs table, in memory : what the abort reads and writes
let jobs;
const row = (id) => jobs.find((j) => j.id == id);
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params = []) => {
      if (/SELECT id FROM AnsibleForms.`jobs` WHERE id = \?/.test(sql)) return row(params[0]) ? [{ id: params[0] }] : [];
      if (/SELECT id FROM AnsibleForms.`jobs` WHERE id=\? AND user=\? AND user_type=\?/.test(sql)) {
        const j = row(params[0]);
        return j && j.user === params[1] && j.user_type === params[2] ? [{ id: j.id }] : [];
      }
      if (/SELECT form, job_type FROM/.test(sql)) return [{ form: row(params[0]).form, job_type: row(params[0]).job_type }];
      if (/SELECT abort_requested/.test(sql)) return [{ abort_requested: row(params[0]).abort_requested || 0 }];
      if (/set abort_requested=1 WHERE id=\?/.test(sql)) {
        row(params[0]).abort_requested = 1;
        return { changedRows: 1 };
      }
      if (/WHERE parent_id=\? AND status='running'/.test(sql)) return jobs.filter((j) => j.parent_id == params[0]).map((j) => ({ id: j.id }));
      return [];
    },
  },
}));

const { default: Form } = await import("../src/models/form.model.js");
const { default: Job } = await import("../src/models/job.model.js");

const owner = { username: "ann", type: "local", roles: ["ops"], options: {} };
const manager = { username: "max", type: "local", roles: ["ops"], options: { manageAllJobs: true } };
const admin = { username: "root", type: "local", roles: ["admin"], options: {} };

beforeEach(() => {
  vi.restoreAllMocks();
  const mine = { user: "ann", user_type: "local", status: "running", job_type: "ansible" };
  jobs = [
    { ...mine, id: 1, form: "Patch" },
    { ...mine, id: 2, form: "Locked" },
    { ...mine, id: 3, form: "Gone" },
    { ...mine, id: 4, form: "Locked", job_type: "build" },
    { ...mine, id: 5, form: "Locked", job_type: "workflow" },
    { ...mine, id: 6, form: "Locked", parent_id: 5 },
    { ...mine, id: 7, form: "Locked", status: "success" },
  ];
  vi.spyOn(Form, "load").mockResolvedValue({ forms: [{ name: "Patch" }, { name: "Locked", abortable: false }] });
});

describe("aborting a job whose form has abortable: false", () => {
  test("refused to its owner and to a role with manageAllJobs, nothing flagged", async () => {
    for (const user of [owner, manager]) {
      await expect(Job.abort(user, 2)).rejects.toMatchObject({ name: "AccessDeniedError", message: expect.stringContaining("'Locked'") });
    }
    expect(row(2).abort_requested).toBeUndefined();
  });

  test("read from every form, so one the user no longer sees keeps its rule", async () => {
    await expect(Job.abort(owner, 2)).rejects.toThrow();
    expect(Form.load).toHaveBeenCalledWith(["admin"]);
  });

  test("a step or a node asked for by itself is refused too", async () => {
    await expect(Job.abort(owner, 6)).rejects.toMatchObject({ name: "AccessDeniedError" });
  });

  test("an admin aborts it, and its running nodes with it", async () => {
    await Job.abort(admin, 5);
    expect([row(5).abort_requested, row(6).abort_requested]).toEqual([1, 1]);
  });

  test("what the app aborts itself is not asked", async () => {
    await Job.requestAbort(2);
    expect(row(2).abort_requested).toBe(1);
  });

  test("another form's job, one whose form is gone and a build abort as before", async () => {
    for (const id of [1, 3, 4]) {
      await Job.abort(owner, id);
      expect(row(id).abort_requested).toBe(1);
    }
  });

  test("the forms cannot be read : refused to a user, not to an admin", async () => {
    Form.load.mockRejectedValue(new Error("config broken"));
    await expect(Job.abort(owner, 1)).rejects.toThrow("config broken");
    await Job.abort(admin, 2);
    expect(row(2).abort_requested).toBe(1);
  });
});

describe("marking the jobs", () => {
  test("those under way, for anyone but an admin", async () => {
    for (const user of [owner, manager]) {
      const marked = await Job.markAbortable(user, structuredClone(jobs));
      expect(marked.filter((r) => r.abortable === false).map((r) => r.id)).toEqual([2, 5, 6]);
    }
    const seen = await Job.markAbortable(admin, structuredClone(jobs));
    expect(seen.every((r) => r.abortable === undefined)).toBe(true);
  });

  test("nothing under way : the forms are not read ; forms that cannot be read : nothing marked", async () => {
    await Job.markAbortable(owner, [structuredClone(row(7))]);
    expect(Form.load).not.toHaveBeenCalled();
    Form.load.mockRejectedValue(new Error("config broken"));
    const marked = await Job.markAbortable(owner, structuredClone(jobs));
    expect(marked.every((r) => r.abortable === undefined)).toBe(true);
  });

  test("the forms list keeps abortable: false, and the jobs list and the job's page are marked", () => {
    expect(read("src/models/form.model.js")).toMatch(/\.\.\.\(form\.abortable === false \? \{ abortable: false \} : \{\}\),/);
    expect(read("src/models/job.model.js").match(/await Job\.markAbortable\(user, await mysql\.do\(query, /g)).toHaveLength(2);
    expect(read("src/controllers/v2/job.controller.js")).toMatch(/Job\.markAbortable\(user, \[restData\]\)/);
  });
});
