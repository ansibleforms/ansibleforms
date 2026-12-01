// Pause and resume of a running playbook (7.10.0, part 1) : the af_events plugin holds the playbook
// before its next task while its pause file is there, says so in the output and as a "paused"
// event, and goes on once it is gone ; the RTE makes and removes that file as the controller asks
// (a socket message, the database in database mode) and turns the plugin's events into the job's
// status ; the hub sends the pauses and takes them back as the database wants them.
import { describe, test, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync } from "child_process";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const queries = [];
let answer = () => [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params = []) => {
      queries.push({ sql, params });
      return answer(sql, params);
    },
    tryDo: async () => ({ affectedRows: 0 }),
  },
}));


const { setJobPaused, pausedJobs, writeEventsAndPauses, artifactsEnv } = await import("../src/rte/ansible-core.js");
const { default: Job } = await import("../src/models/job.model.js");
const hub = await import("../src/runners/rteHub.js");

beforeEach(() => {
  queries.length = 0;
  answer = () => [];
});

// ─── the plugin, in a real playbook ──────────────────────────────────────────
const hasAnsible = spawnSync("ansible-playbook", ["--version"]).status === 0;

describe.skipIf(!hasAnsible)("a playbook paused at task 3", () => {
  test("holds before task 4, says after which task and by whom, and goes on with task 4 once resumed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-pause-"));
    const events = path.join(dir, "events.jsonl");
    const pause = path.join(dir, "pause");
    fs.writeFileSync(events, "");
    // the operator presses Pause while task 3 runs : task 3 makes the pause file, as the RTE would
    fs.writeFileSync(
      path.join(dir, "play.yml"),
      [
        "- hosts: localhost",
        "  gather_facts: false",
        "  tasks:",
        "    - name: one",
        "      debug: { msg: one }",
        "    - name: two",
        "      debug: { msg: two }",
        "    - name: three",
        "      copy: { dest: \"{{ lookup('env', 'AF_PAUSE_FILE') }}\", content: '{\"by\": \"alice\"}' }",
        "    - name: four",
        "      debug: { msg: four }",
        "",
      ].join("\n"),
    );
    const env = artifactsEnv({ ...process.env, ANSIBLE_CALLBACK_PLUGINS: "" }, dir, path.join(dir, "a.json"), events, pause);
    delete env.ANSIBLE_CONFIG;
    const child = spawn("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: dir, env });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const exited = new Promise((r) => child.on("exit", r));
    const read = () => fs.readFileSync(events, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    // held : a paused event after task three, task four not started
    await vi.waitFor(() => expect(read().some((e) => e.type === "paused")).toBe(true), { timeout: 60000, interval: 200 });
    await new Promise((r) => setTimeout(r, 1500));
    const held = read();
    expect(held.find((e) => e.type === "paused").data).toMatchObject({ after: "three", next: "four", by: "alice" });
    expect(held.filter((e) => e.type === "task").map((e) => e.task)).toEqual(["one", "two", "three"]);
    expect(child.exitCode).toBeNull();
    // resumed by bob : the RTE writes who, then removes the pause file
    fs.writeFileSync(`${pause}.resumed`, JSON.stringify({ by: "bob" }));
    fs.unlinkSync(pause);
    expect(await exited).toBe(0);
    const all = read();
    expect(all.filter((e) => e.type === "task").map((e) => e.task)).toEqual(["one", "two", "three", "four"]);
    expect(all.find((e) => e.type === "resumed").data).toEqual({ by: "bob" });
    expect(out).toMatch(/changed: \[Paused by alice\]/);
    expect(out).toMatch(/changed: \[Resumed by bob\]/);
    expect(fs.existsSync(`${pause}.resumed`)).toBe(false);
  }, 120000);
});

// ─── the RTE's side ──────────────────────────────────────────────────────────
describe("the RTE holds a job's playbook as the controller asks", () => {
  test("a pause asked before the playbook started is kept, and taken back", () => {
    expect(setJobPaused(501, true, "alice")).toBe(true);
    expect(setJobPaused(501, true, "alice")).toBe(false);
    expect(pausedJobs()).toContain(501);
    expect(setJobPaused(501, false, "bob")).toBe(true);
    expect(pausedJobs()).not.toContain(501);
  });

  test("the pause file goes in the playbook's environment only with its events", () => {
    expect(artifactsEnv({}, "/tmp", "/tmp/a.json", "/tmp/e.jsonl", "/tmp/pause").AF_PAUSE_FILE).toBe("/tmp/pause");
    expect(artifactsEnv({}, "/tmp", "/tmp/a.json", "", "/tmp/pause").AF_PAUSE_FILE).toBeUndefined();
  });

  test("the plugin's pause and resume move the job's status, in their place among the events", async () => {
    const calls = [];
    const io = {
      writeEvents: async (id, list) => calls.push(["events", list.map((e) => e.type)]),
      paused: async (id, data) => calls.push(["paused", data]),
      resumed: async () => calls.push(["resumed"]),
    };
    await writeEventsAndPauses(io, 7, [{ type: "task" }, { type: "paused", data: { after: "three" } }, { type: "resumed" }, { type: "task" }, { type: "ok" }]);
    expect(calls).toEqual([["events", ["task"]], ["paused", { after: "three" }], ["resumed"], ["events", ["task", "ok"]]]);
  });
});

// ─── the controller's side ───────────────────────────────────────────────────
describe("the controller moves the status as the RTE says", () => {
  test("paused only while the pause is still asked ; resumed only when it is paused", async () => {
    answer = () => ({ affectedRows: 1 });
    expect(await Job.markPaused(9)).toBe(true);
    expect(queries[0].sql).toMatch(/SET status='paused', pause_requested=0, paused_at=\? WHERE id=\? AND status='running' AND pause_requested=1/);
    expect(await Job.markResumed(9)).toBe(true);
    // the time it was paused counted first, then it runs again
    expect(queries[1].sql).toMatch(/SET paused_seconds=COALESCE\(paused_seconds,0\)\+GREATEST\(0,TIMESTAMPDIFF\(SECOND,paused_at,UTC_TIMESTAMP\(\)\)\)/);
    expect(queries[2].sql).toMatch(/SET status='running', paused_at=NULL WHERE id=\? AND status='paused'/);
  });

  test("a pause is wanted while asked, or reached ; with who asked it", async () => {
    answer = () => [{ status: "running", pause_requested: 1, paused_by: "alice" }];
    expect(await Job.pauseWanted(3)).toEqual({ paused: true, by: "alice" });
    answer = () => [{ status: "paused", pause_requested: 0, paused_by: "alice" }];
    expect((await Job.pauseWanted(3)).paused).toBe(true);
    answer = () => [{ status: "running", pause_requested: 0 }];
    expect((await Job.pauseWanted(3)).paused).toBe(false);
  });

  test("the hub stores the RTE's paused and resumed items", async () => {
    answer = () => ({ affectedRows: 1 });
    await hub.storeItem({ rteId: "rte-a", runner: { name: "r" } }, 12, { kind: "paused", after: "three", next: "four" });
    await hub.storeItem({ rteId: "rte-a", runner: { name: "r" } }, 12, { kind: "resumed" });
    expect(queries.map((q) => q.sql).join("\n")).toMatch(/status='paused'[\s\S]*status='running', paused_at=NULL/);
  });

  test("the hub sends a pause once to the RTE holding the job, and takes it back once no longer wanted", async () => {
    const sent = [];
    const entry = { rteId: "rte-a", runner: { name: "r" }, session: { open: true, send: (m) => sent.push(m) && true } };
    answer = (sql) => (/pause_requested=1\)\) AND job_type='ansible'/.test(sql) ? [{ id: 40, host: "rte-a", runner: "r", paused_by: "alice" }] : []);
    await hub.syncPauses([entry], ["rte-a"], new Map([["r", entry]]));
    await hub.syncPauses([entry], ["rte-a"], new Map([["r", entry]]));
    expect(sent).toEqual([{ t: "pause", jobId: 40, paused: true, by: "alice" }]);
    // resumed on another node : the database no longer wants it
    answer = () => [];
    await hub.syncPauses([entry], ["rte-a"], new Map([["r", entry]]));
    expect(sent[1]).toEqual({ t: "pause", jobId: 40, paused: false });
    expect(hub.pauseSent.has(40)).toBe(false);
  });
});
