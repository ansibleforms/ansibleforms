// Pause and resume of a workflow job (7.10.0) : a pause starts no more nodes, the running one
// ends, the job is paused with a line that says after which node and by whom ; a resume, on any
// node, runs it on from its next node(s), from the nodes kept as they ended ; an abort of a paused
// job ends it at once ; a pause asked while the last node runs lets the job end as usual.
import { describe, test, expect, vi, beforeEach } from "vitest";
// the workflow files : the local ones, kept in the test's folder (helpers/diskContent.mjs)
vi.mock("../src/lib/contentStore.js", async () => await import("./helpers/diskContent.mjs"));
import fs from "fs";
import os from "os";
import path from "path";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ─── the database : the jobs table and the nodes kept, in memory ─────────────
const db = { jobs: {}, nodeRuns: {}, output: [] };
const row = (id) => db.jobs[Number(id)];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: vi.fn(async (sql, params = []) => {
      if (sql.startsWith("SELECT status FROM AnsibleForms.`jobs` WHERE id=?")) return [{ status: row(params[0])?.status ?? "running" }];
      if (sql.startsWith("SELECT awx_artifacts FROM")) return [{ awx_artifacts: JSON.stringify(row(params[0])?.artifacts || {}) }];
      if (sql.startsWith("SELECT workflow_hash FROM")) return [{ workflow_hash: row(params[0])?.workflow_hash ?? null }];
      if (sql.startsWith("SELECT output, output_type FROM")) return [];
      if (sql.startsWith("INSERT INTO AnsibleForms.`workflow_node_runs`")) {
        const [jobId, node, status, elapsed, nodeJob, carried, artifacts] = params;
        (db.nodeRuns[jobId] ||= {})[node] = { node, status, elapsed, node_job_id: nodeJob, carried, artifacts };
        return { affectedRows: 1 };
      }
      if (sql.startsWith("SELECT node, status, elapsed, node_job_id, carried, artifacts FROM AnsibleForms.`workflow_node_runs`")) {
        return Object.values(db.nodeRuns[params[0]] || {});
      }
      // the Job model's own statements
      if (/^SELECT id FROM AnsibleForms.`jobs` WHERE id = \?/.test(sql)) return row(params[0]) ? [{ id: params[0] }] : [];
      if (/WHERE id=\? AND user=\? AND user_type=\?/.test(sql)) {
        const j = row(params[0]);
        return j && (j.user ?? "alice") === params[1] && (j.user_type ?? "local") === params[2] ? [{ id: params[0] }] : [];
      }
      if (/^SELECT id FROM AnsibleForms.`jobs` WHERE status='paused' AND paused_at IS NOT NULL AND paused_at < \(UTC_TIMESTAMP\(\) - INTERVAL \? HOUR\)/.test(sql)) {
        return Object.entries(db.jobs).filter(([, j]) => j.status === "paused" && j.pausedHours > params[0]).map(([id]) => ({ id: Number(id) }));
      }
      if (/^SELECT abort_requested FROM/.test(sql)) return [{ abort_requested: row(params[0])?.abort_requested || 0 }];
      if (/^SELECT pause_requested FROM/.test(sql)) return [{ pause_requested: row(params[0])?.pause_requested || 0 }];
      if (/^SELECT status, job_type, parent_id, runner_kind, pause_requested, abort_requested FROM/.test(sql)) return [row(params[0])];
      if (/^SELECT status, job_type, host, awx_workflow FROM/.test(sql)) return [row(params[0])];
      if (/^SELECT runner, job_type FROM/.test(sql)) return [row(params[0])];
      if (/^SELECT paused_by FROM/.test(sql)) return [{ paused_by: row(params[0])?.paused_by }];
      if (/^SELECT runner FROM AnsibleForms.`jobs`/.test(sql)) return [{ runner: null }];
      if (/^SELECT COALESCE\(MAX\(`order`\),0\)/.test(sql)) return [{ last: db.output.length }];
      if (/^SELECT id, form, status, job_type/.test(sql)) return row(params[0]) ? [{ id: Number(params[0]), ...row(params[0]) }] : [];
      if (/SET pause_requested=1, paused_by=\? WHERE id=\? AND status='running'/.test(sql)) {
        const j = row(params[1]);
        if (!j || j.status !== "running" || j.pause_requested || j.abort_requested) return { affectedRows: 0 };
        j.pause_requested = 1;
        j.paused_by = params[0];
        return { affectedRows: 1 };
      }
      if (/SET pause_requested=0, paused_by=NULL WHERE id=\? AND status='running' AND pause_requested=1/.test(sql)) {
        const j = row(params[0]);
        if (!j || j.status !== "running" || !j.pause_requested) return { affectedRows: 0 };
        Object.assign(j, { pause_requested: 0, paused_by: null });
        return { affectedRows: 1 };
      }
      if (/SET status='paused', pause_requested=0, paused_at=\?, pause_state=\? WHERE id=\? AND status='running' AND pause_requested=1/.test(sql)) {
        const j = row(params[2]);
        if (!j || j.status !== "running" || !j.pause_requested || j.abort_requested) return { affectedRows: 0 };
        Object.assign(j, { status: "paused", pause_requested: 0, paused_at: params[0], pause_state: params[1] });
        return { affectedRows: 1 };
      }
      if (/set abort_requested=1 WHERE id=\? AND \(status IN \('running','paused'\)/.test(sql)) {
        const j = row(params[0]);
        if (!j || !["running", "paused"].includes(j.status) || j.abort_requested) return { changedRows: 0 };
        j.abort_requested = 1;
        return { changedRows: 1 };
      }
      if (/^UPDATE AnsibleForms.`jobs` SET \? WHERE id=\? AND status IN \(\?\)/.test(sql)) {
        const [fields, id, from] = params;
        const j = row(id);
        if (!j || !from.includes(j.status)) return { affectedRows: 0 };
        for (const [k, v] of Object.entries(fields)) j[k] = typeof v === "object" && v?.toSqlString ? j[k] : v;
        return { affectedRows: 1 };
      }
      if (/^UPDATE AnsibleForms.`jobs` set \? WHERE id=\?/.test(sql)) {
        Object.assign(row(params[1]) || {}, params[0]);
        return { affectedRows: 1 };
      }
      if (/^INSERT INTO AnsibleForms.`job_output`/.test(sql)) {
        db.output.push(params[0]);
        return { insertId: db.output.length };
      }
      if (/WHERE parent_id=\? AND status='running'/.test(sql)) return [];
      return [];
    }),
  },
}));

const { runWorkflow, pausedRun, canceledGraph, pauseState } = await import("../src/models/workflowRun.js");
const { workflowsOf } = await import("../src/lib/workflowDefs.js");
const { workflowHash } = await import("../src/lib/workflowRelaunch.js");
const { default: Repository } = await import("../src/models/repository.model.js");
const { default: Job, pausable } = await import("../src/models/job.model.js");

// ─── a "New VM" workflow : create the VM, configure the OS, register it in the CMDB ───
const WORKFLOW = `
workflow_job_templates:
  - name: new-vm
    related:
      workflow_nodes:
        - identifier: create
          unified_job_template: { name: create.yaml, type: job_template }
          related: { success_nodes: [{ identifier: configure }] }
        - identifier: configure
          unified_job_template: { name: configure.yaml, type: job_template }
          related: { success_nodes: [{ identifier: cmdb }] }
        - identifier: cmdb
          unified_job_template: { name: cmdb.yaml, type: job_template }
`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "af-wf-pause-"));
fs.writeFileSync(path.join(root, "new-vm.yml"), WORKFLOW);
(await import("../config/app.config.js")).default.workflowsPath = root;
const HASH = workflowHash(workflowsOf(WORKFLOW)[0]);

const alice = { username: "alice", type: "local", roles: ["public"], groups: [], options: {} };
const admin = { username: "root", type: "local", roles: ["admin"], options: {} };

/**
 * A job model for the run : the real pause and pause flag, each node's job a fake one that ends
 * with the status `outcome` gives, once `gate` lets it (a node's job runs as long as the test says).
 */
function fakeJob(jobid, { outcome = () => "success", stats = {}, onLaunch = () => {} } = {}) {
  let nextId = jobid * 100;
  const launched = [];
  const ended = [];
  const printed = [];
  const FakeJob = {
    lastOrder: async () => 0,
    printJobOutput: async (line) => printed.push(line),
    update: async (rec, id) => {
      if (rec.workflow_hash) row(id).workflow_hash = rec.workflow_hash;
      if (rec.awx_workflow) row(id).awx_workflow = rec.awx_workflow;
    },
    isAbortRequested: async (id) => !!row(id)?.abort_requested,
    isPauseRequested: (id) => Job.isPauseRequested(id),
    pauseWorkflow: async (id, opts) => {
      const ok = await Job.pauseWorkflow(id, opts);
      if (ok) printed.push(db.output[db.output.length - 1].output);
      return ok;
    },
    requestAbort: async () => {},
    transitionStatus: async () => true,
    endJobStatus: async (...args) => {
      ended.push(args);
      row(args[0]).status = args[3];
    },
    launch: async ({ formObj, extravars }) => {
      const id = ++nextId;
      launched.push({ playbook: formObj.playbook, extravars });
      db.jobs[id] = { status: outcome(formObj.playbook), artifacts: stats[formObj.playbook] || {} };
      const done = onLaunch(formObj.playbook) || Promise.resolve();
      return { id, completionPromise: done };
    },
  };
  return { FakeJob, launched, ended, printed };
}
const run = (FakeJob, jobid, extra = {}) =>
  runWorkflow({ Job: FakeJob, form: "New VM", formObj: { name: "New VM", type: "workflow", workflow: "new-vm.yml" }, user: alice, extravars: {}, credentials: {}, jobid, ...extra });

beforeEach(() => {
  db.output.length = 0;
});

describe("a workflow job paused during its first node", () => {
  test("stops after it : the node ends, nothing more starts, the job is paused with who and after what", async () => {
    db.jobs[10] = { status: "running", job_type: "workflow", parent_id: null };
    let release;
    const { FakeJob, launched, ended, printed } = fakeJob(10, {
      stats: { "create.yaml": { vm: "web42" } },
      // the first node runs until the operator pressed Pause
      onLaunch: (p) => (p === "create.yaml" ? new Promise((r) => (release = r)) : null),
    });
    const running = run(FakeJob, 10);
    await vi.waitFor(() => expect(launched.length).toBe(1), { timeout: 10000 });
    await Job.pause(alice, 10);
    expect(row(10).pause_requested).toBe(1);
    release();
    await running;
    expect(launched.map((l) => l.playbook)).toEqual(["create.yaml"]);
    expect(ended).toEqual([]);
    expect(row(10).status).toBe("paused");
    expect(row(10).pause_requested).toBe(0);
    expect(printed.join("\n")).toMatch(/changed: \[Paused by alice\]/);
    // what a resume needs : who launched it and its workflow
    expect(JSON.parse(row(10).pause_state)).toMatchObject({ user: { username: "alice" }, formObj: { workflow: "new-vm.yml" } });
    // the graph says so ; create kept as it ended
    expect(JSON.parse(row(10).awx_workflow).status).toBe("paused");
    expect(db.nodeRuns[10].create.status).toBe("successful");
  }, 20000);

  test("resumed : the last two nodes run, with what the first passed on, and it ends", async () => {
    const { FakeJob, launched, ended, printed } = fakeJob(10);
    row(10).status = "running";
    await run(FakeJob, 10, { resume: true });
    expect(launched.map((l) => l.playbook)).toEqual(["configure.yaml", "cmdb.yaml"]);
    expect(launched[0].extravars.vm).toBe("web42");
    expect(printed[0]).toMatch(/Resuming workflow new-vm from new-vm.yml: 1 node\(s\) done/);
    expect(ended.length).toBe(1);
    expect(ended[0][3]).toBe("success");
  }, 20000);

  test("a pause asked while the last node runs : the job ends as usual", async () => {
    db.jobs[11] = { status: "running", job_type: "workflow", parent_id: null };
    let release;
    const { FakeJob, launched, ended } = fakeJob(11, { onLaunch: (p) => (p === "cmdb.yaml" ? new Promise((r) => (release = r)) : null) });
    const running = run(FakeJob, 11);
    await vi.waitFor(() => expect(launched.length).toBe(3), { timeout: 10000 });
    await Job.pause(alice, 11);
    release();
    await running;
    expect(ended.length).toBe(1);
    expect(ended[0][3]).toBe("success");
    expect(row(11).status).toBe("success");
  }, 20000);

  test("a pause taken back before it was reached : the workflow runs on", async () => {
    db.jobs[12] = { status: "running", job_type: "workflow", parent_id: null };
    let release;
    const { FakeJob, launched, ended, printed } = fakeJob(12, { onLaunch: (p) => (p === "create.yaml" ? new Promise((r) => (release = r)) : null) });
    const running = run(FakeJob, 12);
    await vi.waitFor(() => expect(launched.length).toBe(1), { timeout: 10000 });
    await Job.pause(alice, 12);
    await vi.waitFor(() => expect(printed.some((o) => /pausing the workflow/.test(o))).toBe(true), { timeout: 10000 });
    const back = await Job.resume(alice, 12);
    expect(back.withdrawn).toBe(true);
    release();
    await running;
    expect(launched.map((l) => l.playbook)).toEqual(["create.yaml", "configure.yaml", "cmdb.yaml"]);
    expect(printed.join("\n")).toMatch(/pause taken back: the workflow runs on/);
    expect(ended[0][3]).toBe("success");
  }, 20000);
});

describe("pause and resume, the API's rules", () => {
  test("only a workflow job of its own or a playbook on an RTE can pause", () => {
    expect(pausable({ job_type: "workflow", parent_id: null })).toBe(true);
    expect(pausable({ job_type: "workflow", parent_id: 4 })).toBe(false);
    expect(pausable({ job_type: "ansible", runner_kind: "rte" })).toBe(true);
    for (const kind of ["awx", "aap", "ascender", "semaphore", "rundeck", "jenkins"]) expect(pausable({ job_type: "awx", runner_kind: kind })).toBe(false);
    expect(pausable({ job_type: "multistep" })).toBe(false);
  });

  test("an AWX job, a job that is not running, or a second pause : refused", async () => {
    db.jobs[20] = { status: "running", job_type: "awx", runner_kind: "aap", user: "alice", user_type: "local" };
    await expect(Job.pause(admin, 20)).rejects.toThrow(/cannot pause/);
    db.jobs[21] = { status: "success", job_type: "workflow", parent_id: null };
    await expect(Job.pause(admin, 21)).rejects.toThrow(/not running/);
    db.jobs[22] = { status: "running", job_type: "workflow", parent_id: null };
    await Job.pause(admin, 22);
    await expect(Job.pause(admin, 22)).rejects.toThrow(/Pause already requested/);
  });

  test("resuming a job that is not paused : refused", async () => {
    db.jobs[23] = { status: "success", job_type: "workflow" };
    await expect(Job.resume(admin, 23)).rejects.toThrow(/not paused/);
  });

  test("a workflow changed since it paused : not resumed, and the run refuses it too", async () => {
    db.jobs[24] = { status: "paused", job_type: "workflow", workflow_hash: "sha256:other", pause_state: JSON.stringify(pauseState(alice, { workflow: "new-vm.yml" })) };
    await expect(Job.resume(admin, 24)).rejects.toThrow(/workflow changed/);
    await expect(pausedRun(24, HASH)).rejects.toThrow(/changed since job 24 paused/);
    expect(row(24).status).toBe("paused");
  });

  test("a paused workflow job aborted : it ends at once, paused -> aborted, what never ran will not", async () => {
    const graph = JSON.stringify({ status: "paused", nodes: [{ name: "create", status: "successful" }, { name: "configure", status: "pending" }] });
    db.jobs[25] = { status: "paused", job_type: "workflow", parent_id: null, host: null, awx_workflow: graph, user: "alice", user_type: "local" };
    await Job.abort(admin, 25);
    expect(row(25).status).toBe("aborted");
    expect(row(25).abort_requested).toBe(0);
    expect(db.output.map((o) => o.output).join("\n")).toMatch(/workflow aborted while paused by root/);
    const after = JSON.parse(row(25).awx_workflow);
    expect(after.status).toBe("canceled");
    expect(after.nodes[1].do_not_run).toBe(true);
  });

  test("the graph of a canceled pause keeps what ran", () => {
    const g = JSON.parse(canceledGraph({ status: "paused", nodes: [{ status: "successful" }, { status: "pending", do_not_run: true }] }));
    expect(g.nodes).toEqual([{ status: "successful" }, { status: "pending", do_not_run: true }]);
  });

  test("someone else's job : no pause, no resume", async () => {
    db.jobs[26] = { status: "running", job_type: "workflow", parent_id: null, user: "bob", user_type: "local" };
    const mysql = (await import("../src/models/db.model.js")).default;
    const before = mysql.do.getMockImplementation();
    try {
      await expect(Job.pause(alice, 26)).rejects.toThrow(/do not have access/);
      await expect(Job.resume(alice, 26)).rejects.toThrow(/do not have access/);
    } finally {
      expect(before).toBeTruthy();
    }
  });
});

describe("the pause time limit (JOB_PAUSE_MAX_HOURS)", () => {
  test("a job paused longer is aborted ; one paused less, and a running one, are left", async () => {
    for (const id of Object.keys(db.jobs)) if (db.jobs[id].status === "paused") db.jobs[id].status = "aborted";
    db.jobs[30] = { status: "paused", job_type: "workflow", parent_id: null, host: null, pausedHours: 30 };
    db.jobs[31] = { status: "paused", job_type: "workflow", parent_id: null, host: null, pausedHours: 2 };
    db.jobs[32] = { status: "running", job_type: "workflow", parent_id: null, pausedHours: 99 };
    expect(await Job.abortPausedTooLong(24)).toBe(1);
    expect(row(30).status).toBe("aborted");
    expect(row(31).status).toBe("paused");
    expect(row(32).status).toBe("running");
    expect(db.output.map((o) => o.output).join("\n")).toMatch(/aborted after 24 hours paused \(JOB_PAUSE_MAX_HOURS\)/);
  });
});

// ─── the graph of a running node : its start, the graph counts its time up from it (#1530) ───
describe("the graph's start of a running node", () => {
  test("a running node has its start, the others none ; once it ended it has none", async () => {
    db.jobs[40] = { status: "running", job_type: "workflow", parent_id: null };
    let release;
    const { FakeJob, launched } = fakeJob(40, { onLaunch: (p) => (p === "configure.yaml" ? new Promise((r) => (release = r)) : null) });
    const before = Date.now();
    const running = run(FakeJob, 40);
    await vi.waitFor(() => expect(launched.length).toBe(2), { timeout: 10000 });
    // configure runs : its start (ISO, not before the run), create's and cmdb's none
    const during = JSON.parse(row(40).awx_workflow).nodes;
    const configure = during.find((n) => n.name === "configure");
    expect(configure.status).toBe("running");
    expect(Date.parse(configure.started)).toBeGreaterThanOrEqual(before - 1000);
    expect(new Date(configure.started).toISOString()).toBe(configure.started);
    expect(during.filter((n) => n.name !== "configure").every((n) => !("started" in n))).toBe(true);
    release();
    await running;
    // ended : no node keeps a start, each has its time
    const after = JSON.parse(row(40).awx_workflow).nodes;
    expect(after.every((n) => !("started" in n))).toBe(true);
    expect(after.find((n) => n.name === "configure").status).toBe("successful");
  }, 20000);
});
