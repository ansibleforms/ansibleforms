// The check toggle of a form (lib/checkMode.js, #1728) : who may tick it, what it adds to the job,
// how it reaches steps, nodes and relaunches - and that a dry run is refused, never run for real,
// where check mode does not apply.
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const inserted = [];
let rawRow = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      if (/^INSERT INTO AnsibleForms.`jobs`/.test(sql)) inserted.push(params);
      return /^INSERT|^UPDATE/.test(sql) ? { insertId: inserted.length, affectedRows: 1, changedRows: 1 } : /^SELECT raw_form_data/.test(sql) ? rawRow : [];
    },
  },
}));
let form;
vi.mock("../src/models/form.model.js", () => ({
  default: { load: vi.fn(async () => ({ constants: {}, forms: [structuredClone(form)] })) },
}));
const dispatched = [];
const runnerRow = { name: "r", type: "awx" };
vi.mock("../src/runners/orchestrator.js", () => ({
  approvalGate: async () => {},
  dispatch: async (ctx) => { dispatched.push(ctx); return true; },
  resolveRunner: async () => ({ row: runnerRow, impl: { checkRefusal: async () => "prompt" } }),
}));

const { default: Job } = await import("../src/models/job.model.js");
const { nodeExtravars } = await import("../src/models/workflowRun.js");
const { checkAvailability } = await import("../src/lib/checkAvailability.js");
const { checkForChild, takeCheckToggle, markCheckRun, carriedCheck, productWithoutCheck, awxCheckRefusal, semaphoreCheckRefusal } = await import("../src/lib/checkMode.js");

const user = { username: "alice", type: "local", roles: ["admin"], options: { allowCheckMode: true, allowJobRelaunch: true } };
const launch = (extravars, as = user) => Job.launch({ form: "demo", user: as, extravars, rawFormData: {}, fromClient: true, validated: true });

beforeEach(() => {
  inserted.length = 0;
  dispatched.length = 0;
  form = { name: "demo", type: "ansible", playbook: "a.yml", fields: [] };
});

describe("a launch with check ticked", () => {
  test("runs in check mode with the diff, and the job says so", async () => {
    await launch({ __check__: true });
    expect(JSON.parse(inserted[0].extravars)).toMatchObject({ __check__: true, __diff__: true, __checkMode__: true });
    expect(inserted[0].check_mode).toBe(1);
  });

  test("the form's own diff wins", async () => {
    form.diff = false;
    await launch({ __check__: true });
    expect(JSON.parse(inserted[0].extravars).__diff__).not.toBe(true);
  });

  test("a launch without it is no dry run", async () => {
    await launch({ __diff__: true });
    const ev = JSON.parse(inserted[0].extravars);
    expect(ev.__checkMode__).toBeUndefined();
    expect(ev.__check__).toBeFalsy();
    expect(ev.__diff__).toBeFalsy();
    expect(inserted[0].check_mode).toBeUndefined();
  });

  test("a form with a __check__ field decides by itself, without the role option", async () => {
    form.fields = [{ name: "__check__", type: "checkbox" }];
    await launch({ __check__: true }, { ...user, options: {} });
    const ev = JSON.parse(inserted[0].extravars);
    expect(ev.__check__).toBe(true);
    expect(ev.__checkMode__).toBeUndefined();
    expect(inserted[0].check_mode).toBe(1);
  });

  test("an agent's mark asks for a dry run whatever the form's __check__ field says, with the same permission", async () => {
    form.fields = [{ name: "__check__", type: "checkbox" }];
    await launch({ __check__: false, __checkMode__: true });
    expect(JSON.parse(inserted[0].extravars)).toMatchObject({ __check__: true, __checkMode__: true });
    await expect(launch({ __checkMode__: true }, { ...user, options: {} })).rejects.toMatchObject({ code: "CHECK_FORBIDDEN" });
  });

  test("without the role option it is refused, and no job is made", async () => {
    await expect(launch({ __check__: true }, { ...user, options: {} })).rejects.toMatchObject({ name: "AccessDeniedError", code: "CHECK_FORBIDDEN" });
    expect(inserted).toHaveLength(0);
  });

  test.each(["rundeck", "jenkins"])("a %s form is refused, and no job is made", async (type) => {
    form = { name: "demo", type, template: "x", fields: [] };
    await expect(launch({ __check__: true })).rejects.toMatchObject({ code: "NO_CHECK_MODE" });
    expect(inserted).toHaveLength(0);
  });
});

describe("what a dry run hands on", () => {
  const parent = { __check__: true, __diff__: true, __checkMode__: true, a: 1, key: { b: 2 } };

  test("a workflow's node gets it, with a key of the extravars too", () => {
    expect(nodeExtravars(parent, {}, {})).toMatchObject({ __check__: true, __diff__: true, __checkMode__: true, a: 1 });
    expect(nodeExtravars(parent, {}, { extra_vars_key: "key" })).toEqual({ b: 2, __check__: true, __diff__: true, __checkMode__: true });
  });

  test("an artifact cannot turn it off, nor mark a real run", () => {
    expect(nodeExtravars(parent, {}, {}, { __check__: false }).__check__).toBe(true);
    expect(nodeExtravars({ a: 1 }, {}, {}, { __checkMode__: true }).__checkMode__).toBeUndefined();
  });

  test("a form's own check reaches its nodes and steps, unless the step says its own ; a relaunch builds it anew", () => {
    expect(nodeExtravars({ __check__: true, a: 1 }, {}, {})).toEqual({ a: 1, __check__: true });
    expect(checkForChild({ __check__: true, __diff__: false }, undefined)).toEqual({ __check__: true, __diff__: false });
    expect(checkForChild({ __check__: true }, false)).toEqual({});
    expect(checkForChild({ __check__: false })).toEqual({});
    expect(checkForChild(parent, false).__check__).toBe(true);
    expect(carriedCheck({ __check__: true })).toEqual({});
  });

  test("a schedule marked as a dry run stays one, whatever its launch options say", async () => {
    await Job.launch({ form: "demo", user, extravars: { __checkMode__: true, __check__: false } });
    expect(JSON.parse(inserted[0].extravars).__check__).toBe(true);
    expect(inserted[0].check_mode).toBe(1);
  });

  test("its values, read to edit and relaunch it, say it was one", async () => {
    vi.spyOn(Job, "findById").mockResolvedValue({ id: 1, form: "demo", status: "success", user: "alice", user_type: "local", check_mode: 1 });
    rawRow = [{ raw_form_data: JSON.stringify({ __form__: "demo", a: 1 }) }];
    expect(await Job.getRawFormData(user, 1)).toEqual({ a: 1, __checkMode__: true });
    rawRow = [];
    vi.restoreAllMocks();
  });

  test("a relaunch under enforce stays a dry run", async () => {
    form.launchValidation = "enforce";
    const launched = vi.spyOn(Job, "launch").mockResolvedValue({ id: 2 });
    vi.spyOn(Job, "sendEventNotification").mockResolvedValue();
    vi.spyOn(Job, "findById").mockResolvedValue({
      id: 1, form: "demo", status: "success", user: "alice", user_type: "local", credentials: "{}",
      extravars: JSON.stringify(parent), raw_form_data: JSON.stringify({ __form__: "demo" }),
    });
    await Job.relaunchWithValues({ user, id: 1, values: { x: 1 } });
    expect(launched.mock.calls[0][0].serverExtravars).toMatchObject({ __check__: true, __diff__: true, __checkMode__: true });
    vi.restoreAllMocks();
  });

  test("a job that ran for real can be relaunched as a dry run, replayed or with changes", async () => {
    const launched = vi.spyOn(Job, "launch").mockResolvedValue({ id: 2 });
    vi.spyOn(Job, "sendEventNotification").mockResolvedValue();
    vi.spyOn(Job, "findById").mockResolvedValue({
      id: 1, form: "demo", status: "success", user: "alice", user_type: "local", credentials: "{}",
      extravars: "{}", raw_form_data: JSON.stringify({ __form__: "demo" }),
    });
    for (const values of [{}, { x: 1 }]) {
      expect(await Job.relaunchWithValues({ user, id: 1, values, preview: true })).toMatchObject({ checkMode: false });
      expect(await Job.relaunchWithValues({ user, id: 1, values, check: true, preview: true })).toMatchObject({ checkMode: true });
      await Job.relaunchWithValues({ user, id: 1, values, check: true });
      expect(launched.mock.calls.at(-1)[0].serverExtravars).toMatchObject({ __check__: true, __diff__: true, __checkMode__: true });
    }
    await expect(Job.relaunchWithValues({ user: { ...user, options: { allowJobRelaunch: true } }, id: 1, check: true })).rejects.toMatchObject({ code: "CHECK_FORBIDDEN" });
    vi.restoreAllMocks();
  });
});

describe("where check mode does not apply", () => {
  test("AWX : a workflow template, or a job type that is not prompted", () => {
    expect(awxCheckRefusal({ type: "workflow_job_template" })).toBe("workflow");
    expect(awxCheckRefusal({ type: "job_template", ask_job_type_on_launch: false, job_type: "run" })).toBe("prompt");
    expect(awxCheckRefusal({ type: "job_template", ask_job_type_on_launch: true })).toBeNull();
    expect(awxCheckRefusal({ type: "job_template", job_type: "check" })).toBeNull();
  });

  test("Semaphore : a template that is not Ansible's", () => {
    expect(semaphoreCheckRefusal({ app: "terraform" })).toBe("app");
    expect(semaphoreCheckRefusal({ app: "ansible" })).toBeNull();
    expect(semaphoreCheckRefusal({})).toBeNull();
  });

  test("a multistep with a Jenkins step", () => {
    expect(productWithoutCheck({ type: "multistep", steps: [{ type: "ansible" }, { type: "jenkins" }] })).toBe("Jenkins");
    expect(productWithoutCheck({ type: "multistep", steps: [{ type: "ansible" }] })).toBeNull();
  });

  test("the form is told why as it opens, and a template one of its fields picks is left to the launch", async () => {
    expect(await checkAvailability({ type: "ansible" })).toEqual({ available: true });
    expect(await checkAvailability({ type: "rundeck" })).toEqual({ available: false, reason: "runner", name: "Rundeck" });
    expect(await checkAvailability({ type: "awx", template: "t" })).toEqual({ available: false, reason: "prompt", name: "t" });
    expect(await checkAvailability({ type: "awx", template: "t", fields: [{ name: "__template__" }] })).toEqual({ available: true });
  });
});

describe("the toggle's keys", () => {
  test("are taken out of the client's extravars", () => {
    const ev = { __check__: true, __diff__: true, a: 1 };
    expect(takeCheckToggle(ev, new Set())).toBe(true);
    expect(ev).toEqual({ a: 1 });
  });

  test("a true written another way asks for it too, never dropped into a real run", () => {
    for (const value of ["true", "yes", 1, "True"]) expect(takeCheckToggle({ __check__: value }, new Set())).toBe(true);
    for (const value of [false, "false", 0, "", null]) expect(takeCheckToggle({ __check__: value }, new Set())).toBe(false);
  });

  test("but not a field's of the form", () => {
    const ev = { __check__: true, __diff__: false };
    expect(takeCheckToggle(ev, new Set(["__diff__"]))).toBe(true);
    expect(ev).toEqual({ __diff__: false });
    markCheckRun(ev, {});
    expect(ev.__diff__).toBe(false);
  });
});
