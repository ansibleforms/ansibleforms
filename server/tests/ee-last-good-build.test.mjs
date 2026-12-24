// The last good build of an execution environment (lib/eeBuilds.js) : its job holds the image the
// environment's jobs run in, so the retention keeps it, it is not deleted by hand while the
// environment is there, and it is listed however many builds came after it.
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// the jobs table, and the environments of the Designer
let jobs;
let defined;
let queries;
const lastGood = () => {
  const last = new Map();
  for (const j of jobs) if (j.job_type === "build" && j.status === "success") last.set(j.target, Math.max(last.get(j.target) || 0, j.id));
  return [...last.values()].map((id) => ({ id }));
};
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, vars = []) => {
      queries.push({ sql, vars });
      if (/^SELECT MAX\(id\)/.test(sql)) return lastGood();
      if (/FROM AnsibleForms\.`jobs` WHERE job_type = \? ORDER BY/.test(sql)) return jobs.filter((j) => j.job_type === "build").sort((a, b) => b.id - a.id).slice(0, vars[1]);
      if (/FROM AnsibleForms\.`jobs` WHERE id IN \(\?\) ORDER BY/.test(sql)) return jobs.filter((j) => vars[0].includes(j.id)).sort((a, b) => b.id - a.id);
      if (/^SELECT id FROM AnsibleForms\.`jobs` WHERE id = \?/.test(sql)) return jobs.filter((j) => j.id === Number(vars[0])).map((j) => ({ id: j.id }));
      if (/^SELECT j\.\*/.test(sql)) return jobs.filter((j) => j.id === Number(vars[1])).map((j) => ({ ...j }));
      if (/^SELECT id FROM/.test(sql)) {
        const kept = /id NOT IN \(\?\)/.test(sql) ? vars[2] : [];
        return jobs.filter((j) => vars[0].includes(j.status) && !kept.includes(j.id)).map((j) => ({ id: j.id }));
      }
      if (/^DELETE FROM AnsibleForms\.`jobs`/.test(sql)) {
        const ids = [].concat(vars[0]).map(Number);
        const before = jobs.length;
        jobs = jobs.filter((j) => !ids.includes(j.id));
        return { affectedRows: before - jobs.length };
      }
      return [];
    },
  },
}));
vi.mock("../src/lib/eeImages.js", () => ({ listImages: async () => defined, getImage: async () => null }));

const Job = (await import("../src/models/job.model.js")).default;
const { listBuilds } = await import("../src/lib/eeBuilds.js");
const { resolveJobImage } = await import("../src/lib/jobImages.js");

const admin = { username: "admin", type: "local", roles: ["admin"], options: {} };
const build = (id, target, status = "success") => ({
  id,
  target,
  status,
  job_type: "build",
  notifications: "{}",
  extravars: JSON.stringify({ __build__: { ref: `registry.example.com/${target}:${id}`, registry: "team" } }),
});
const ids = () => jobs.map((j) => j.id).sort((a, b) => a - b);

beforeEach(() => {
  queries = [];
  jobs = [build(1, "my-ee"), build(2, "my-ee"), build(3, "my-ee", "failed"), build(4, "gone"), { id: 5, job_type: "ansible", status: "success", target: "x.yml", notifications: "{}" }];
  defined = [{ name: "my-ee", error: "" }];
});

describe("the last good build of an execution environment", () => {
  test("the retention removes every other old job, and the environment stays usable", async () => {
    assert.equal(await Job.removeOlderThan(90), 3);
    assert.deepEqual(ids(), [2, 4]);
    assert.equal((await resolveJobImage("my-ee")).image, "registry.example.com/my-ee:2");
  });

  test("it is not deleted by hand while the environment is there", async () => {
    await assert.rejects(Job.delete(admin, "2"), { name: "ConflictError", message: /last good build of execution environment 'my-ee'/ });
    assert.deepEqual(ids(), [1, 2, 3, 4, 5]);
  });

  test("an earlier one, a failed one, one of an environment removed since and any other job are", async () => {
    for (const id of ["1", "3", "4", "5"]) await Job.delete(admin, id);
    assert.deepEqual(ids(), [2]);
  });

  test("built again, the one before can be deleted", async () => {
    jobs.push(build(6, "my-ee"));
    await Job.delete(admin, "2");
    assert.equal((await resolveJobImage("my-ee")).image, "registry.example.com/my-ee:6");
  });

  test("it is found behind more builds than the list holds", async () => {
    for (let id = 10; id < 215; id++) jobs.push(build(id, "other", "failed"));
    const list = await listBuilds();
    assert.equal(list.length, 202);
    assert.deepEqual(list.slice(-2).map((b) => b.id), [4, 2], "the last good ones come after the newest 200");
    assert.equal((await resolveJobImage("my-ee")).image, "registry.example.com/my-ee:2");
  });

  test("a list that holds every build asks for no more", async () => {
    assert.deepEqual((await listBuilds()).map((b) => b.id), [4, 3, 2, 1]);
    assert.equal(queries.length, 1);
  });
});
