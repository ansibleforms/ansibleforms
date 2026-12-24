// The notification of an abandoned job (Job.notifyAbandoned) : a sweep abandons it with an UPDATE,
// so its notification is sent later, by the worker, once whatever the number of nodes, when it is
// still abandoned. onStatus: any (or none) and abandoned send it, failed does not.
import { describe, test, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// the jobs that waited long enough, as the select answers them, and each one's row
let due;
let rows;
let queries;
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params = []) => {
      queries.push({ sql, params });
      if (/abandoned_at <=/.test(sql)) return due.map((id) => ({ id }));
      if (/SET abandoned_notified=1/.test(sql)) {
        const row = rows[params[0]];
        if (row?.status !== "abandoned" || row.abandoned_notified) return { affectedRows: 0 };
        row.abandoned_notified = 1;
        return { affectedRows: 1 };
      }
      return [];
    },
  },
}));

const { default: Job } = await import("../src/models/job.model.js");

const schemaOf = (file) => JSON.parse(read(file));

beforeEach(() => {
  queries = [];
  due = [1, 2];
  rows = { 1: { status: "abandoned", abandoned_notified: 0 }, 2: { status: "abandoned", abandoned_notified: 0 } };
  vi.restoreAllMocks();
});

describe("which abandoned jobs are notified", () => {
  test("each once, with two nodes at it and at the runs after", async () => {
    const send = vi.spyOn(Job, "sendStatusNotification").mockResolvedValue(true);
    const sent = await Promise.all([Job.notifyAbandoned(), Job.notifyAbandoned()]);
    expect(sent[0] + sent[1]).toBe(2);
    expect(await Job.notifyAbandoned()).toBe(0);
    expect(send.mock.calls.map((c) => c[0]).sort()).toEqual([1, 2]);
  });

  test("not one followed again meanwhile", async () => {
    rows[1].status = "running";
    const send = vi.spyOn(Job, "sendStatusNotification").mockResolvedValue(true);
    expect(await Job.notifyAbandoned()).toBe(1);
    expect(send.mock.calls).toEqual([[2]]);
  });

  test("only after a wait, never the old ones, nor a multistep whose step still runs", async () => {
    due = [];
    await Job.notifyAbandoned();
    const { sql, params } = queries[0];
    expect(sql).toMatch(/j\.abandoned_at <= \(UTC_TIMESTAMP\(\) - INTERVAL \? MINUTE\)/);
    expect(params[0]).toBe(10);
    // from before 7 : no node followed them ; and the ones quiet for a month
    expect(sql).toMatch(/j\.tracker IS NOT NULL/);
    expect(sql).toMatch(/j\.start > \(NOW\(\) - INTERVAL \? DAY\)/);
    expect(sql).toMatch(/NOT EXISTS .*c\.parent_id=j\.id AND c\.status IN \('running','paused','approve'\)/);
  });

  test("every statement that abandons a job keeps the time, but the one of a restore", () => {
    for (const file of ["src/models/job.model.js", "src/rte/abandon.js", "src/rte/server.js", "src/lib/jobResume.js"]) {
      const writes = read(file).match(/set (j\.)?status='abandoned'.*/gi) || [];
      expect(writes.length, file).toBeGreaterThan(0);
      for (const w of writes) expect(w, file).toMatch(/abandoned_at=UTC_TIMESTAMP\(\)/);
    }
    // the jobs of a backup's time notify nobody when it is restored
    expect(read("src/models/backup.model.js")).toMatch(/SET abandoned_at=NULL WHERE abandoned_at IS NOT NULL AND abandoned_notified=0/);
  });
});

describe("what onStatus sends it", () => {
  const send = async (onStatus) => {
    vi.spyOn(Job, "findById").mockResolvedValue({
      id: 1, form: "Nightly", job_type: "ansible", status: "abandoned", output: "", status_message: null,
      notifications: JSON.stringify({ ...(onStatus ? { onStatus } : {}), recipients: ["ops@example.com"] }),
    });
    vi.spyOn(Job, "_splitChannels").mockResolvedValue({ mail: [], others: [] });
    vi.spyOn(Job, "_notifyChannels").mockResolvedValue(false);
    vi.spyOn(Job, "_sendMails").mockResolvedValue(true);
    return Job.sendStatusNotification(1);
  };

  test("any, none and abandoned do ; failed does not", async () => {
    expect(await send(["any"])).toBe(true);
    expect(await send(null)).toBe(true);
    expect(await send(["abandoned"])).toBe(true);
    expect(await send(["failed"])).toBe(false);
  });

  test("both schemas know the value everywhere they know onStatus", () => {
    for (const schema of ["schema/form_schema.json", "schema/public/form_schema.json"]) {
      const lists = [];
      JSON.stringify(schemaOf(schema), (key, value) => {
        if (key === "onStatus") lists.push(value.items.enum);
        return value;
      });
      expect(lists.length, schema).toBeGreaterThan(0);
      for (const list of lists) expect(list, schema).toContain("abandoned");
    }
  });
});
