// The approval timeout (models/approvalVote.model.js, Job.expireApprovals) : an approval may say
// how long it waits (approval.timeout, in seconds, as AWX's and Ascender's) and what it becomes
// then (onTimeout : reject by default, or approve, as Ascender's on_timeout). Each wait stamps
// when it expires ; the End expired approvals system task, every minute, approves or rejects the
// jobs past it, marks the approval timedOut, says it in the output and sends the timeout event's
// notification. A timeout is no vote. A workflow's approval node takes its own timeout and
// on_timeout, else the form's.
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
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

// the jobs waiting for approval, as the sweep reads them, and what was written
let waiting = [];
const sent = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      sent.push({ sql, params });
      if (/^SELECT id, form, job_type, approval, extravars, credentials FROM AnsibleForms\.`jobs` WHERE status='approve'/.test(sql)) return waiting;
      if (/^UPDATE AnsibleForms\.`jobs` SET approval=\? WHERE id=\? AND status='approve'$/.test(sql)) {
        const job = waiting.find((j) => j.id === params[1] && j.status !== "gone");
        return { affectedRows: job ? 1 : 0 };
      }
      return [];
    },
  },
}));

const { default: ApprovalVote, timeoutOf, onTimeoutOf, timeoutLine } = await import("../src/models/approvalVote.model.js");
const { workflowsOf } = await import("../src/lib/workflowDefs.js");
const { workflowHash } = await import("../src/lib/workflowRelaunch.js");
const { limitedStage } = await import("../src/lib/approvalStages.js");
// the config as the model reads it (vitest.config.mjs aliases it to the shared stub)
const { default: appConfig } = await import("../../config/app.config.js");
const { SYSTEM_TASKS } = await import("../src/lib/systemTasks.js");
const { default: Job } = await import("../src/models/job.model.js");

const NOW = new Date("2026-12-16T12:00:00Z");
const job = (approval, over = {}) => ({
  id: 5, form: "Deploy", job_type: "ansible", extravars: '{"a":1}', credentials: "{}", approval: JSON.stringify(approval), ...over,
});
const past = (seconds) => new Date(NOW.getTime() - seconds * 1000).toISOString();

beforeEach(() => {
  waiting = [];
  sent.length = 0;
  vi.restoreAllMocks();
  vi.spyOn(Job, "sendEventNotification").mockResolvedValue(true);
  vi.spyOn(Job, "printJobOutput").mockResolvedValue();
  vi.spyOn(Job, "lastOrder").mockResolvedValue(10);
  vi.spyOn(Job, "continue").mockResolvedValue({ id: 5 });
  vi.spyOn(Job, "transitionStatus").mockResolvedValue(true);
});

describe("the approval's timeout", () => {
  test("whole seconds above 0, else none ; onTimeout approve, else reject (deny is reject)", () => {
    expect(timeoutOf(null)).toBe(0);
    expect(timeoutOf({ timeout: 0 })).toBe(0);
    expect(timeoutOf({ timeout: -5 })).toBe(0);
    expect(timeoutOf({ timeout: 1.5 })).toBe(0);
    expect(timeoutOf({ timeout: "7200" })).toBe(7200);
    expect(onTimeoutOf({})).toBe("reject");
    expect(onTimeoutOf({ onTimeout: "deny" })).toBe("reject");
    expect(onTimeoutOf({ onTimeout: "approve" })).toBe("approve");
  });

  test("each wait stamps when it expires ; none without a timeout", () => {
    const round = ApprovalVote.newRound({ title: "Go?", timeout: 3600 }, NOW);
    expect(round.asked).toBe(NOW.toISOString());
    expect(round.expires).toBe("2026-12-16T13:00:00.000Z");
    expect(ApprovalVote.newRound({ title: "Go?" }, NOW)).not.toHaveProperty("expires");
  });

  test("a new wait starts afresh : the last one's expiry and outcome are not carried", () => {
    const again = ApprovalVote.newRound({ timeout: 60, expires: "2020-01-01T00:00:00Z", timedOut: "reject" }, NOW);
    expect(again.expires).toBe("2026-12-16T12:01:00.000Z");
    expect(again).not.toHaveProperty("timedOut");
  });

  test("its output line, as Ascender says it", () => {
    expect(timeoutLine("approve", 7200)).toBe("changed: [automatically approved after 7200 seconds]");
    expect(timeoutLine("reject", 60)).toBe("changed: [expired after 60 seconds]");
  });
});

describe("the sweep (Job.expireApprovals)", () => {
  test("leaves a job whose approval has not expired yet", async () => {
    waiting = [job({ timeout: 60, expires: new Date(NOW.getTime() + 1000).toISOString() })];
    await expect(Job.expireApprovals(NOW)).resolves.toBe(0);
    expect(Job.transitionStatus).not.toHaveBeenCalled();
    expect(Job.continue).not.toHaveBeenCalled();
  });

  test("rejects an expired job by default : rejected, marked, said, notified ; no vote", async () => {
    waiting = [job({ timeout: 60, expires: past(1), round: "r" })];
    await expect(Job.expireApprovals(NOW)).resolves.toBe(1);
    const [, from, to] = Job.transitionStatus.mock.calls[0];
    expect(from).toEqual(["approve"]);
    expect(to.status).toBe("rejected");
    expect(JSON.parse(to.approval)).toMatchObject({ round: "r", timedOut: "reject" });
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [expired after 60 seconds]", "stderr", 5, 11);
    expect(Job.sendEventNotification).toHaveBeenCalledWith(5, "timeout", null, expect.stringMatching(/expired after 60 seconds and was rejected\.$/));
    expect(sent.some((s) => /approval_votes/.test(s.sql))).toBe(false);
  });

  test("approves one that says so : marked, then continued as an approval continues it", async () => {
    waiting = [job({ timeout: 7200, onTimeout: "approve", expires: past(5) })];
    await expect(Job.expireApprovals(NOW)).resolves.toBe(1);
    const marking = sent.find((s) => s.sql.startsWith("UPDATE"));
    expect(JSON.parse(marking.params[0]).timedOut).toBe("approve");
    expect(Job.continue).toHaveBeenCalledWith(expect.objectContaining({
      form: "Deploy", jobid: 5, extravars: { a: 1 }, line: "changed: [automatically approved after 7200 seconds]",
    }));
    expect(Job.sendEventNotification).toHaveBeenCalledWith(5, "timeout", null, expect.stringMatching(/approved automatically\.$/));
  });

  test("a workflow's approval node approved by its timeout runs on", async () => {
    waiting = [job({ timeout: 30, onTimeout: "approve", expires: past(1) }, { job_type: "workflow" })];
    await Job.expireApprovals(NOW);
    expect(Job.transitionStatus.mock.calls[0][2]).toMatchObject({ status: "running", end: null });
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [automatically approved after 30 seconds]", "stdout", 5, 11);
    expect(Job.continue).not.toHaveBeenCalled();
  });

  test("a decision taken a moment before wins : nothing done, nothing sent", async () => {
    Job.transitionStatus.mockResolvedValue(false);
    waiting = [job({ timeout: 60, expires: past(1) }), job({ timeout: 60, onTimeout: "approve", expires: past(1) }, { id: 6, status: "gone" })];
    await expect(Job.expireApprovals(NOW)).resolves.toBe(0);
    expect(Job.continue).not.toHaveBeenCalled();
    expect(Job.sendEventNotification).not.toHaveBeenCalled();
  });

  test("one job failing does not stop the others", async () => {
    Job.transitionStatus.mockRejectedValueOnce(new Error("deadlock")).mockResolvedValue(true);
    waiting = [job({ timeout: 60, expires: past(1) }), job({ timeout: 60, expires: past(1) }, { id: 6 })];
    await expect(Job.expireApprovals(NOW)).resolves.toBe(1);
  });

  test("tells the browsers : a job changed", () => {
    expect(read("src/models/job.model.js")).toMatch(/"continue", "expireApprovals",/);
  });
});

describe("the approval time limit of the settings (APPROVAL_MAX_HOURS)", () => {
  afterEach(() => { appConfig.approvalMaxHours = 0; });

  test("off by default : only the approvals with a timeout of their own are read", async () => {
    expect(read("config/app.config.js")).toMatch(/process\.env\.APPROVAL_MAX_HOURS \|\| "0"/);
    waiting = [job({ asked: past(1000 * 3600) })];
    await expect(Job.expireApprovals(NOW)).resolves.toBe(0);
    expect(sent[0].sql).toMatch(/\$\.expires/);
  });

  test("rejects an approval asked that long ago, one already waiting too, and says the hours", async () => {
    appConfig.approvalMaxHours = 24;
    waiting = [job({ onTimeout: "approve", asked: past(24 * 3600 + 1) }), job({ asked: past(23 * 3600) }, { id: 6 })];
    await expect(Job.expireApprovals(NOW)).resolves.toBe(1);
    expect(sent[0].sql).not.toMatch(/\$\.expires/);
    expect(Job.transitionStatus).toHaveBeenCalledTimes(1);
    expect(Job.transitionStatus.mock.calls[0][2].status).toBe("rejected");
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [expired after 24 hours (APPROVAL_MAX_HOURS)]", "stderr", 5, 11);
    expect(Job.sendEventNotification).toHaveBeenCalledWith(5, "timeout", null, expect.stringMatching(/after 24 hours and was rejected\.$/));
  });

  test("a longer timeout of its own is kept ; a stage counts from its own start", () => {
    const own = { timeout: 200000, asked: past(90000), expires: new Date(NOW.getTime() + 110000000).toISOString() };
    expect(limitedStage(own, 24)).not.toHaveProperty("limitHours");
    const staged = { asked: past(999999), stages: [{}, {}], current: { index: 1, asked: past(3600), timeout: 0, onTimeout: "approve" } };
    expect(limitedStage(staged, 2)).toMatchObject({ onTimeout: "reject", limitHours: 2, expires: new Date(NOW.getTime() + 3600000).toISOString() });
    // never asked (a job of an older version), no approval, no limit : as it is
    expect(limitedStage({ title: "Go?" }, 24).expires).toBeUndefined();
    expect(limitedStage(null, 24)).toBeNull();
    expect(limitedStage(staged, 0)).not.toHaveProperty("limitHours");
  });
});

describe("the End expired approvals system task", () => {
  test("runs every minute, its cron a setting of its own", () => {
    const task = SYSTEM_TASKS.find((t) => t.key === "approvalTimeouts");
    expect(task).toMatchObject({ cron: "* * * * *", name: "End expired approvals" });
    expect(task.schedule).toMatchObject({ env: "APPROVAL_TIMEOUTS_CRON", config: "approvalTimeoutsCron" });
    expect(read("src/services/cron.service.js")).toMatch(/register\('approvalTimeouts', async \(\) => \{\s*try \{\s*const ended = \(await Job\.expireApprovals\(\)\)/);
    expect(read("config/app.config.js")).toMatch(/approvalTimeoutsCron: \(process\.env\.APPROVAL_TIMEOUTS_CRON \|\| ""\)\.trim\(\),/);
    expect(read("help.yaml")).toMatch(/- name: APPROVAL_TIMEOUTS_CRON\n {4}version: 7\.12\.0/);
  });
});

describe("a workflow's approval node", () => {
  const file = (ujt) => `controller_workflows:\n  - name: wf\n    related:\n      workflow_nodes:\n        - identifier: gate\n          unified_job_template: ${JSON.stringify(ujt)}\n`;

  test("reads Ascender's on_timeout : approve, deny (reject), else ''", () => {
    const on = (v) => workflowsOf(file({ type: "workflow_approval_template", name: "Gate", timeout: 60, on_timeout: v }))[0].nodes[0].on_timeout;
    expect(on("approve")).toBe("approve");
    expect(on("deny")).toBe("reject");
    expect(on(undefined)).toBe("");
    expect(on("maybe")).toBe("");
  });

  test("asks its own timeout and on_timeout, else the form's ; the run waits for the sweep", () => {
    const run = read("src/models/workflowRun.js");
    expect(run).toMatch(/timeout: node\.timeout \|\| timeoutOf\(formObj\.approval\),/);
    expect(run).toMatch(/onTimeout: node\.on_timeout \|\| onTimeoutOf\(formObj\.approval\),/);
    expect(run).not.toMatch(/waiting\.timeout/);
  });

  test("a workflow that does not say hashes as before", () => {
    const [wf] = workflowsOf(file({ type: "workflow_approval_template", name: "Gate", timeout: 0 }));
    const before = { ...wf, nodes: wf.nodes.map(({ on_timeout, ...n }) => n) }; // eslint-disable-line no-unused-vars
    expect(workflowHash(wf)).toBe(workflowHash(before));
  });
});

describe("the form and its notifications", () => {
  test("the schema takes timeout, onTimeout and the timeout event", () => {
    const schema = JSON.parse(read("schema/form_schema.json"));
    const text = JSON.stringify(schema);
    expect(text).toMatch(/"timeout":\{"type":"integer","minimum":0\},"onTimeout":\{"type":"string","enum":\["approve","reject"\]\}/);
    expect(text.match(/"enum":\["any","launch","relaunch","delete","approve","reject","timeout"\]/g)).toHaveLength(2);
  });

  test("the timeout event's sentences and subject, in every language", async () => {
    for (const l of ["en", "de", "fr", "it", "es", "nl", "ca", "pt", "ja", "zh", "pl"]) {
      const { default: m } = await import(`../src/locales/${l}.js`);
      expect(m.email.jobevent.timeoutApproved, l).toContain("{seconds}");
      expect(m.email.jobevent.timeoutRejected, l).toContain("{seconds}");
      expect(m.email.jobevent.timeoutRejected, l).toMatch(/[.。]$/);
      expect(m.email.subject.event.timeout, l).toBeTruthy();
    }
  });
});
