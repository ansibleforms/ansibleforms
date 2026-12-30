// The jobs of a form that does not let them be relaunched (allowRelaunch: false), as Ascender's
// prevent_relaunch : the server already refuses the relaunch ; the jobs list and the job page now
// mark them (relaunchable: false), so the GUI shows Relaunch disabled rather than offering what
// would be refused. A form the user no longer sees is marked the same way, as its relaunch fails.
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

vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));

const { default: Form } = await import("../src/models/form.model.js");
const { default: Job } = await import("../src/models/job.model.js");

const relauncher = (roles = ["ops"]) => ({ username: "u", type: "local", roles, options: { allowJobRelaunch: true } });
const rows = () => [
  { id: 1, form: "Patch", job_type: "ansible" },
  { id: 2, form: "Locked", job_type: "ansible" },
  { id: 3, form: "Gone", job_type: "awx" },
  { id: 4, form: "ee", job_type: "build" },
];
let roleSet = 0;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(Form, "load").mockResolvedValue({ forms: [{ name: "Patch" }, { name: "Locked", allowRelaunch: false }, { name: "ee" }] });
});

describe("marking the jobs", () => {
  test("a form that turns it off, or one no longer seen : relaunchable false ; the rest untouched", async () => {
    const marked = await Job.markRelaunchable(relauncher([`r${roleSet++}`]), rows());
    expect(marked.map((r) => r.relaunchable)).toEqual([undefined, false, false, undefined]);
    expect(marked.map((r) => r.relaunch_off)).toEqual([undefined, "form", "gone", undefined]);
  });

  test("an execution environment's build keeps its own rule", async () => {
    vi.spyOn(Form, "load").mockResolvedValue({ forms: [] });
    const [, , , build] = await Job.markRelaunchable(relauncher([`r${roleSet++}`]), rows());
    expect(build.relaunchable).toBeUndefined();
  });

  test("a user who may not relaunch at all : nothing read, nothing marked", async () => {
    const marked = await Job.markRelaunchable({ roles: ["x"], options: {} }, rows());
    expect(Form.load).not.toHaveBeenCalled();
    expect(marked.every((r) => r.relaunchable === undefined)).toBe(true);
  });

  test("forms that cannot be read : nothing marked (the relaunch still answers for itself)", async () => {
    Form.load.mockRejectedValue(new Error("config broken"));
    const marked = await Job.markRelaunchable(relauncher([`r${roleSet++}`]), rows());
    expect(marked.every((r) => r.relaunchable === undefined)).toBe(true);
  });

  test("the forms are read once a while per set of roles, not at every list", async () => {
    const user = relauncher([`r${roleSet++}`]);
    await Job.markRelaunchable(user, rows());
    await Job.markRelaunchable(user, rows());
    expect(Form.load).toHaveBeenCalledTimes(1);
  });
});

describe("where it is marked", () => {
  test("the forms list keeps allowRelaunch: false, the list the marks are read from", () => {
    expect(read("src/models/form.model.js")).toMatch(/\.\.\.\(form\.allowRelaunch === false \? \{ allowRelaunch: false \} : \{\}\),/);
  });


  test("the jobs list and the job page", () => {
    const model = read("src/models/job.model.js");
    expect(model).toMatch(/const markListed = async \(user, rows\) => Job\.markRelaunchable\(user, await markVoted\(user, /);
    // every list of jobs : the plain one (an admin's, a user's) and the page
    expect(model.match(/await markListed\(user, /g)).toHaveLength(3);
    expect(read("src/controllers/v2/job.controller.js")).toMatch(/Job\.markRelaunchable\(user, \[restData\]\)/);
  });
});
