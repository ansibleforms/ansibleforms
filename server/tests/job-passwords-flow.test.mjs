// A password field through a job's life : never readable in anything written to the database, and
// always the real value at the runner - at a launch, after an approval, in a relaunch, in a
// multistep's step and in a job sent to an RTE.
import { describe, test, expect, beforeEach, vi } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const SECRET = "FAKE-1234";

// the jobs table, in memory, and every parameter sent to the database
let jobs;
let sent;
vi.mock("../src/models/db.model.js", () => {
  const run = async (sql, params) => {
    sent.push(JSON.stringify(params ?? null));
    const list = [].concat(params ?? []);
    if (/^INSERT INTO AnsibleForms.`jobs`/.test(sql)) {
      const id = jobs.length + 1;
      jobs.push({ id, ...params });
      return { insertId: id };
    }
    const row = jobs.find((j) => String(j.id) === String(list[list.length - 1]));
    const set = sql.match(/^UPDATE AnsibleForms\.`?jobs`? SET (extravars|raw_form_data)\s*=\s*\?/);
    if (set && row) row[set[1]] = list[0];
    if (/SET status='running', tracker=/.test(sql) && row) row.status = "running";
    if (/job_output/.test(sql) && !/no_of_records/.test(sql)) return [];
    if (/^\s*SELECT.*FROM AnsibleForms\.`?jobs`?/s.test(sql)) {
      const found = jobs.filter((j) => list.some((p) => String(p) === String(j.id)));
      return found.length ? found.map((j) => ({ ...j })) : [];
    }
    return { affectedRows: 1, changedRows: 1 };
  };
  return { default: { do: run, tryDo: run, transaction: async (fn) => fn(run) } };
});
let form;
vi.mock("../src/models/form.model.js", () => ({ default: { load: async () => ({ forms: [structuredClone(form)] }) } }));
vi.mock("../src/models/credential.model.v2.js", () => ({ default: { resolveCredentialMap: async () => ({}), resolveCredential: async () => ({}) } }));

// the runner : what it was given, and what the output shows of it meanwhile
let launched;
vi.mock("../src/models/runner.model.js", () => ({
  default: { findByName: async (name) => ({ name, type: "awx" }), findDefault: async () => ({ name: "awx-1", type: "awx" }) },
}));
vi.mock("../src/runners/index.js", async (original) => ({
  ...(await original()),
  getRunner: () => ({
    type: "awx",
    capabilities: { template: true },
    launch: async (ctx) => {
      const { maskOutput } = await import("../src/lib/outputMask.js");
      launched.push({ extravars: ctx.extravars, shown: maskOutput(ctx.jobId, `pw is ${SECRET}`) });
      const job = jobs.find((j) => j.id === ctx.jobId);
      if (job) job.status = "success";
      return true;
    },
  }),
}));

const { default: Job } = await import("../src/models/job.model.js");
const { isSealed, sealValue } = await import("../src/lib/jobPasswords.js");
const appConfig = (await import("./__mocks__/app.config.js")).default;
const user = { username: "root", type: "local", roles: ["admin"], options: { allowJobRelaunch: true } };

const template = { name: "f", type: "awx", template: "t", launchValidation: "off", fields: [{ name: "pw", type: "password", model: "db.pw" }, { name: "host", type: "text" }] };
const values = () => ({ db: { pw: SECRET }, host: "web1" });
const runs = (n) => vi.waitFor(() => expect(launched).toHaveLength(n));

beforeEach(() => {
  jobs = [];
  sent = [];
  launched = [];
  form = structuredClone(template);
  Object.assign(appConfig, { encryptionSecret: "a".repeat(32), encryptionSecretPrevious: null, encryptionSecretDefault: "d".repeat(32) });
  // around the launch, not under test
  for (const name of ["sendEventNotification", "sendStatusNotification", "printJobOutput", "endJobStatus"]) vi.spyOn(Job, name).mockResolvedValue(false);
  vi.spyOn(Job, "lastOrder").mockResolvedValue(0);
});

const nothingReadable = () => expect(sent.filter((p) => p.includes(SECRET))).toEqual([]);

describe("a password field", () => {
  test("launched : stored encrypted, given to the runner, masked in the output and in the API", async () => {
    await Job.launch({ form: "f", user, extravars: values(), rawFormData: { pw: SECRET, host: "web1" }, fromClient: true });
    await runs(1);
    expect(launched[0].extravars).toMatchObject(values());
    expect(launched[0].shown).toBe("pw is ********");
    expect(isSealed(JSON.parse(jobs[0].extravars).db.pw)).toBe(true);
    // the form lost its password field since : still masked
    const masked = JSON.parse(await Job.maskExtravars("another form", jobs[0].extravars));
    expect(masked.db.pw).toBe("********");
    nothingReadable();
  });

  test("approved : still encrypted while it waits and once it runs, one that waited readable too", async () => {
    await Job.launch({ form: "f", user, extravars: values() });
    await runs(1);
    for (const stored of [jobs[0].extravars, JSON.stringify(values())]) {
      Object.assign(jobs[0], { status: "approve", extravars: stored });
      await Job.continue({ form: "f", user, extravars: JSON.parse(stored), jobid: 1 });
    }
    await runs(3);
    expect(launched[2].extravars).toMatchObject(values());
    expect(isSealed(JSON.parse(jobs[0].extravars).db.pw)).toBe(true);
    nothingReadable();
  });

  test("relaunched : the same value again ; refused, with no job made, once its key is gone", async () => {
    await Job.launch({ form: "f", user, extravars: values() });
    await runs(1);
    await Job.relaunch(user, 1, false);
    await runs(2);
    expect(launched[1].extravars).toMatchObject(values());
    nothingReadable();
    appConfig.encryptionSecret = "b".repeat(32);
    await expect(Job.relaunch(user, 1, false)).rejects.toThrow(/Job 1 cannot be relaunched.*ENCRYPTION_SECRET/);
    expect(jobs).toHaveLength(2);
  });

  test("in a multistep's step with a key, whose slice no longer follows the form's paths", async () => {
    form = { ...template, type: "multistep", steps: [{ name: "s1", type: "awx", template: "t", key: "db" }] };
    await Job.launch({ form: "f", user, extravars: values() });
    await runs(1);
    expect(launched[0].extravars.pw).toBe(SECRET);
    expect(launched[0].shown).toBe("pw is ********");
    expect(isSealed(JSON.parse(jobs[1].extravars).pw)).toBe(true);
    nothingReadable();
  });

  test("named in an approval's message shows its mask", async () => {
    const said = vi.spyOn(Job, "_splitChannels").mockResolvedValue({ mail: [], others: [{ name: "c" }] });
    const channels = vi.spyOn(Job, "_notifyChannels").mockResolvedValue(true);
    await Job.sendApprovalNotification({ title: "pw $(db.pw)", message: "$(db.pw) on $(host)", channels: ["c"] }, { db: { pw: sealValue(SECRET) }, host: "web1" }, 1);
    expect(JSON.stringify(channels.mock.calls)).toContain("******** on web1");
    said.mockRestore();
    channels.mockRestore();
  });

  test("a runner that cannot get it : the job fails, saying why, and nothing is launched", async () => {
    const { dispatch } = await import("../src/runners/orchestrator.js");
    const sealed = { db: { pw: sealValue(SECRET) } };
    appConfig.encryptionSecret = "b".repeat(32);
    expect(await dispatch({ jobId: 1, jobType: "awx", formType: "awx", extravars: sealed })).toBe(false);
    expect(Job.endJobStatus.mock.calls[0].join(" ")).toMatch(/failed.*another ENCRYPTION_SECRET/);
    expect(launched).toHaveLength(0);
  });
});
