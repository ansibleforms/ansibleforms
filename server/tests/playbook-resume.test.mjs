// A resumable playbook (every playbook, 7.10.0, part 2) : its RTE records checkpoints as it runs
// (facts through the af_facts cache plugin, registered results and set_fact through af_events, and
// its first unfinished task), the controller stores them encrypted ; a playbook whose runner
// restarted is parked, paused, and a Resume starts it again at its first unfinished task with them,
// or is refused (Abort only) when something before that point cannot be restored.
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

const { artifactsEnv, checkpointEnv, resumeArgs } = await import("../src/rte/ansible-core.js");
const { storeCheckpoints, loadCheckpoints, resumeRefusal } = await import("../src/lib/jobCheckpoints.js");
const { parkResumable } = await import("../src/rte/abandon.js");
const { default: crypto } = await import("../src/lib/crypto.js");
const { default: appConfig } = await import("./__mocks__/app.config.js");
appConfig.encryptionSecret ||= "0123456789abcdef0123456789abcdef";

beforeEach(() => {
  queries.length = 0;
  answer = () => [];
});

// ─── the plugins, in a real playbook ─────────────────────────────────────────
const hasAnsible = spawnSync("ansible-playbook", ["--version"]).status === 0;

/**
 * Runs a playbook on localhost with the RTE's environment for a resumable playbook.
 *
 * Args:
 *   dir (string): its folder (play.yml in it).
 *   extra (string[]): more arguments.
 *   resume (object|null): what a resume restores ({ facts, vars }).
 *
 * Returns:
 *   Promise<object>: { code, out, checkpoints : the lines written }.
 */
async function runPlaybook(dir, extra = [], resume = null) {
  const events = path.join(dir, "events.jsonl");
  const cp = path.join(dir, "checkpoints.jsonl");
  fs.writeFileSync(events, "");
  fs.writeFileSync(cp, "");
  let resumeFile = "";
  if (resume) {
    resumeFile = path.join(dir, "resume.json");
    fs.writeFileSync(resumeFile, JSON.stringify(resume));
  }
  const env = checkpointEnv(artifactsEnv({ ...process.env, ANSIBLE_CALLBACK_PLUGINS: "" }, dir, path.join(dir, "a.json"), events, path.join(dir, "pause")), cp, resumeFile);
  const child = spawn("ansible-playbook", ["-i", "localhost,", "-c", "local", ...extra, "play.yml"], { cwd: dir, env });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise((r) => child.on("exit", r));
  const checkpoints = fs.readFileSync(cp, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { code, out, checkpoints };
}

const PLAY = [
  "- hosts: localhost",
  "  gather_facts: false",
  "  vars:",
  "    greeting: hello",
  "  tasks:",
  "    - name: create the vm",
  "      command: echo web42",
  "      register: vm",
  "    - name: remember its size",
  "      set_fact: { size: large }",
  "    - name: configure the os",
  "      debug: { msg: configuring }",
  "    - name: register it in the cmdb",
  "      debug: { msg: \"{{ vm.stdout }} {{ size }}\" }",
  "",
].join("\n");

describe.skipIf(!hasAnsible)("a resumable playbook's checkpoints, in a real run", () => {
  test("its registered results, its set_fact and, before each task, its first unfinished task", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-resume-"));
    fs.writeFileSync(path.join(dir, "play.yml"), PLAY);
    const { code, checkpoints } = await runPlaybook(dir);
    expect(code).toBe(0);
    const vars = Object.assign({}, ...checkpoints.filter((c) => c.type === "vars" && c.host === "localhost").map((c) => c.value));
    expect(vars.vm.stdout).toBe("web42");
    expect(vars.size).toBe("large");
    const progress = checkpoints.filter((c) => c.type === "progress").map((c) => c.value);
    expect(progress.map((p) => p.next)).toEqual(["create the vm", "remember its size", "configure the os", "register it in the cmdb"]);
    expect(progress.every((p) => p.blockers.length === 0)).toBe(true);
  }, 120000);

  test("started again at its first unfinished task, with its registered variables set back", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-resume-"));
    fs.writeFileSync(path.join(dir, "play.yml"), PLAY);
    const args = resumeArgs(["-e", "@x.json", "play.yml"], { startAt: "register it in the cmdb", failed: [] }).slice(2, -1);
    expect(args).toEqual(["--start-at-task", "register it in the cmdb"]);
    const { code, out } = await runPlaybook(dir, args, { facts: {}, vars: { localhost: { vm: { stdout: "web42" }, size: "large" } } });
    expect(code).toBe(0);
    expect(out).toMatch(/Restored the variables of 1 host\(s\) from the checkpoints/);
    expect(out).toMatch(/"msg": "web42 large"/);
    expect(out).not.toMatch(/TASK \[create the vm\]/);
  }, 120000);

  test("what cannot be restored stops a resume after it : a dynamic include, a duplicate name, a pending handler", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-resume-"));
    fs.writeFileSync(path.join(dir, "more.yml"), "- name: included\n  debug: { msg: included }\n");
    fs.writeFileSync(
      path.join(dir, "play.yml"),
      [
        "- hosts: localhost",
        "  gather_facts: false",
        "  handlers:",
        "    - name: restart",
        "      debug: { msg: restarted }",
        "  tasks:",
        "    - name: change",
        "      command: /bin/true",
        "      notify: restart",
        "    - name: same",
        "      debug: { msg: one }",
        "    - name: same",
        "      debug: { msg: two }",
        "    - name: include",
        "      include_tasks: more.yml",
        "    - name: after",
        "      debug: { msg: after }",
        "",
      ].join("\n"),
    );
    const { code, checkpoints } = await runPlaybook(dir);
    expect(code).toBe(0);
    const at = (name) => checkpoints.filter((c) => c.type === "progress" && c.value.next === name).map((c) => c.value.blockers.join(" | "));
    expect(at("same")[0]).toMatch(/a handler was notified and has not run yet/);
    expect(at("same")[1]).toMatch(/used twice/);
    expect(at("after")[0]).toMatch(/includes tasks dynamically/);
  }, 120000);
});

// ─── the arguments of a resume ───────────────────────────────────────────────
describe("a resume's arguments", () => {
  test("at its first unfinished task, its failed hosts left out of its limit", () => {
    expect(resumeArgs(["-i", "inv", "--limit", "web", "p.yml"], { startAt: "four", failed: ["web2", "a b"] })).toEqual([
      "-i", "inv", "--limit", "web,!web2", "--start-at-task", "four", "p.yml",
    ]);
    expect(resumeArgs(["p.yml"], { startAt: "four", failed: ["web2"] })).toEqual(["--limit", "all,!web2", "--start-at-task", "four", "p.yml"]);
    // started again from its start : as it was
    expect(resumeArgs(["p.yml"], { startAt: "", failed: [] })).toEqual(["p.yml"]);
  });

  test("the fact cache and the checkpoints in the playbook's environment", () => {
    const env = checkpointEnv({}, "/tmp/cp.jsonl", "/tmp/resume.json");
    expect(env.ANSIBLE_CACHE_PLUGIN).toBe("af_facts");
    expect(env.ANSIBLE_CACHE_PLUGINS.split(":")[0]).toMatch(/src[/\\]rte[/\\]cache_plugins$/);
    expect(env.AF_CHECKPOINT_FILE).toBe("/tmp/cp.jsonl");
    expect(env.AF_RESUME_FILE).toBe("/tmp/resume.json");
    expect(checkpointEnv({}, "/tmp/cp.jsonl").AF_RESUME_FILE).toBeUndefined();
  });
});

// ─── the controller's store ──────────────────────────────────────────────────
describe("the controller keeps the checkpoints encrypted", () => {
  test("facts and variables encrypted, the progress plain ; read back as they were", async () => {
    answer = () => ({ affectedRows: 1 });
    await storeCheckpoints(7, [
      { type: "facts", host: "web1", value: { os: "debian" } },
      { type: "vars", host: "web1", value: { vm: { stdout: "s3cret" } } },
      { type: "progress", value: { next: "four", blockers: [] } },
    ]);
    const rows = queries.find((q) => q.sql.startsWith("INSERT INTO AnsibleForms.`job_checkpoints`")).params[0];
    expect(rows.map((r) => r.slice(0, 4))).toEqual([
      [7, "web1", "facts", ""],
      [7, "web1", "var", "vm"],
      [7, "", "progress", ""],
    ]);
    expect(rows[1][4]).not.toContain("s3cret");
    expect(JSON.parse(crypto.decrypt(rows[1][4]))).toEqual({ stdout: "s3cret" });
    expect(JSON.parse(rows[2][4])).toEqual({ next: "four", blockers: [] });
    answer = () => rows.map(([, host, kind, name, value]) => ({ host, kind, name, value }));
    expect(await loadCheckpoints(7)).toEqual({ facts: { web1: { os: "debian" } }, vars: { web1: { vm: { stdout: "s3cret" } } }, progress: { next: "four", blockers: [] } });
  });

  test("a resume is refused without checkpoints, with a blocker, or with no task to start at", () => {
    expect(resumeRefusal(null)).toMatch(/no checkpoint/);
    expect(resumeRefusal({ next: "x", blockers: ["a handler was notified and has not run yet"] })).toMatch(/handler/);
    expect(resumeRefusal({ next: "", blockers: [] })).toMatch(/no task to start at/);
    expect(resumeRefusal({ next: "four", blockers: [] })).toBeNull();
    expect(resumeRefusal({ next: "", restart: true, blockers: [] })).toBeNull();
  });
});

describe("a resumable playbook its runner lost", () => {
  test("is parked, paused with no process, and says where Resume starts it again", async () => {
    answer = (sql) => {
      if (sql.startsWith("SELECT j.id, c.value AS progress")) return [{ id: 31, progress: JSON.stringify({ next: "four", blockers: [] }) }, { id: 32, progress: JSON.stringify({ next: "x", blockers: ["a handler was notified and has not run yet"] }) }];
      if (sql.startsWith("UPDATE AnsibleForms.`jobs` SET status='paused'")) return { affectedRows: 1 };
      if (sql.startsWith("SELECT COALESCE(MAX(`order`),0)")) return [{ last: 9 }];
      return { affectedRows: 1 };
    };
    expect(await parkResumable("j.host=?", ["rte-a"])).toEqual([31, 32]);
    const lines = queries.filter((q) => q.sql.startsWith("INSERT INTO AnsibleForms.`job_output`")).map((q) => q.params[0]);
    expect(lines[0]).toMatchObject({ job_id: 31, order: 10, output_type: "stderr" });
    expect(lines[0].output).toMatch(/paused, Resume starts it again at task four/);
    expect(lines[1].output).toMatch(/cannot resume \(a handler was notified and has not run yet\): abort it/);
    expect(queries.find((q) => q.sql.startsWith("UPDATE AnsibleForms.`jobs` SET status='paused'")).sql).toMatch(/host=NULL, pid=NULL/);
  });
});

describe("Resume of a playbook its runner lost", () => {
  const admin = { username: "root", type: "local", roles: ["admin"], options: {} };
  const setup = (job, progress) => {
    answer = (sql) => {
      if (/^SELECT id FROM AnsibleForms.`jobs` WHERE id = \?/.test(sql)) return [{ id: job.id }];
      if (/^SELECT id, form, status, job_type/.test(sql)) return [job];
      if (/kind='progress'/.test(sql)) return progress ? [{ value: JSON.stringify(progress) }] : [];
      if (/^UPDATE AnsibleForms.`jobs` SET \? WHERE id=\? AND status IN \(\?\)/.test(sql)) return { affectedRows: 1 };
      if (/COALESCE\(MAX/.test(sql)) return [{ last: 3 }];
      if (/^SELECT runner FROM/.test(sql)) return [{ runner: null }];
      if (/^SELECT abort_requested FROM/.test(sql)) return [{ abort_requested: 0 }];
      return [];
    };
  };

  test("starts it again at its first unfinished task, followed by this node", async () => {
    const { default: Job } = await import("../src/models/job.model.js");
    setup({ id: 40, status: "paused", job_type: "ansible", host: null, resumable: 1 }, { next: "register it in the cmdb", blockers: [] });
    await Job.resume(admin, 40);
    const moved = queries.find((q) => /^UPDATE AnsibleForms.`jobs` SET \? WHERE id=\? AND status IN \(\?\)/.test(q.sql));
    expect(moved.params[0]).toMatchObject({ status: "running", pause_requested: 0 });
    expect(moved.params[0].tracker).toBeTruthy();
    expect(moved.params[2]).toEqual(["paused"]);
    const line = queries.find((q) => q.sql.startsWith("INSERT INTO AnsibleForms.`job_output`"));
    expect(line.params[0].output).toMatch(/Resumed by root: the playbook starts again at task register it in the cmdb/);
  });

  test("refused, with the reason, when it is not resumable or stopped where nothing can be restored", async () => {
    const { default: Job } = await import("../src/models/job.model.js");
    setup({ id: 41, status: "paused", job_type: "ansible", host: null, resumable: 0 }, null);
    await expect(Job.resume(admin, 41)).rejects.toThrow(/kept no checkpoint \(it started before 7\.10\.0\)\. Abort it/);
    setup({ id: 42, status: "paused", job_type: "ansible", host: null, resumable: 1 }, { next: "x", blockers: ["a handler was notified and has not run yet"] });
    await expect(Job.resume(admin, 42)).rejects.toThrow(/a handler was notified/);
    expect(await Job.resumeRefusal({ id: 42, status: "paused", job_type: "ansible", host: null, resumable: 1 })).toMatch(/handler/);
    // its process alive (its RTE holds it) : nothing refuses it
    expect(await Job.resumeRefusal({ id: 43, status: "paused", job_type: "ansible", host: "rte-a", resumable: 0 })).toBeNull();
  });
});

describe("an RTE that comes back without a resumable playbook", () => {
  test("parks it and abandons only the others", async () => {
    const { abandonJobs } = await import("../src/rte/abandon.js");
    answer = (sql) => {
      if (sql.startsWith("SELECT j.id, c.value AS progress")) return [{ id: 57, progress: JSON.stringify({ next: "four", blockers: [] }) }];
      if (sql.startsWith("SELECT COALESCE(MAX(`order`),0)")) return [{ last: 1 }];
      return { affectedRows: 1, changedRows: 0 };
    };
    await abandonJobs({ id: 57 });
    const abandon = queries.find((q) => /SET status='abandoned'/.test(q.sql));
    expect(abandon.sql).toMatch(/id NOT IN \(\?\)/);
    expect(abandon.params).toEqual([57, [57]]);
  });
});
