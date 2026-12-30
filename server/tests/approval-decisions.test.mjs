// Observability > Insights > Approvals : how each approval ended, kept (models/approvalDecision.model.js)
// and a period's (lib/insightLists.js).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import appConfig from "./__mocks__/app.config.js";

process.env.LOG_PATH ||= "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const queries = [];
let answers = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: vi.fn(async (sql, vars) => {
      queries.push({ sql, vars });
      const hit = answers.find(([part]) => sql.includes(part));
      if (hit?.[1] instanceof Error) throw hit[1];
      return hit ? hit[1] : [];
    }),
  },
}));

const { default: ApprovalDecision, waitedSeconds } = await import("../src/models/approvalDecision.model.js");
const { default: Job } = await import("../src/models/job.model.js");
const { describeApprovals, decisionsKeptSince, MAX_ROWS } = await import("../src/lib/insightLists.js");

const now = new Date("2026-12-29T10:00:00.000Z");
const asked = "2026-12-29T09:58:30.000Z";
const approval = { title: "Go live", roles: ["admin"], round: "r1", asked };
const insert = () => queries.find((q) => q.sql.includes("INSERT INTO AnsibleForms.`approval_decisions`"));
const shown = appConfig.showObservability;
beforeEach(() => {
  queries.length = 0;
  answers = [];
});
afterEach(() => {
  appConfig.showObservability = shown;
  vi.restoreAllMocks();
});

describe("how long a job waited", () => {
  it("is since its approval, or its stage running, was asked", () => {
    expect(waitedSeconds(approval, now)).toBe(90);
    expect(waitedSeconds({ asked: "2026-12-01T00:00:00Z", stages: [{}, {}], current: { asked } }, now)).toBe(90);
    // (a clock behind the one that asked)
    expect(waitedSeconds({ asked: "2026-12-29T10:00:05.000Z" }, now)).toBe(0);
    expect(waitedSeconds({}, now)).toBe(null);
  });
});

describe("a decision kept", () => {
  const job = { id: 42, form: "Deploy" };

  it("has everybody who approved it, and who they stood in for", async () => {
    answers = [["approval_votes", [{ user: "ann", on_behalf_of: null }, { user: "bob", on_behalf_of: "ldap/maria" }]]];
    await ApprovalDecision.record({ job, approval, result: "approve", comment: "ok", now });
    expect(queries[0].vars).toEqual([42, "r1", "approve"]);
    expect(insert().vars).toEqual([now, 42, "Deploy", "Go live", "approve", 0, "ann, bob", "ldap/maria", "ok", 90]);
  });

  it("that timed out has nobody", async () => {
    await ApprovalDecision.record({ job, approval, result: "reject", timedOut: true, now });
    expect(queries.some((q) => q.sql.includes("approval_votes"))).toBe(false);
    expect(insert().vars.slice(4)).toEqual(["reject", 1, null, null, null, 90]);
  });

  it("is not kept while the observability is off, nor for a job without an approval", async () => {
    await ApprovalDecision.record({ job, approval: null, result: "approve" });
    expect(queries).toHaveLength(0);
    appConfig.showObservability = false;
    await ApprovalDecision.record({ job, approval, result: "approve" });
    await ApprovalDecision.fillFromVotes();
    // only the old ones go
    expect(queries.filter((q) => !q.sql.startsWith("DELETE"))).toHaveLength(0);
  });

  it("filled from the votes, leaves out an approval of a job that ended rejected or aborted", async () => {
    await ApprovalDecision.fillFromVotes();
    expect(insert().sql).toContain("AND NOT (v.vote = 'approve' AND COALESCE(j.status, '') IN ('rejected', 'aborted'))");
  });

  it("never fails the approval", async () => {
    answers = [["INSERT", new Error("gone")]];
    await expect(ApprovalDecision.record({ job, approval, result: "approve" })).resolves.toBeUndefined();
  });
});

describe("a job's approval", () => {
  const user = { username: "root", type: "local", roles: ["admin"], options: {} };
  const waiting = (kept) =>
    vi.spyOn(Job, "findById").mockResolvedValue({ id: 42, form: "Deploy", job_type: "workflow", status: "approve", user: "ann", user_type: "local", counter: 1, approval: JSON.stringify(kept) });
  beforeEach(() => {
    for (const quiet of ["printJobOutput", "sendEventNotification", "sendApprovalNotification"]) vi.spyOn(Job, quiet).mockResolvedValue();
    vi.spyOn(Job, "lastOrder").mockResolvedValue(1);
  });

  it("approved or rejected is kept once", async () => {
    for (const [act, result] of [["approve", "approve"], ["reject", "reject"]]) {
      queries.length = 0;
      waiting(approval);
      vi.spyOn(Job, "transitionStatus").mockResolvedValue({ affectedRows: 1 });
      await Job[act](user, 42, "said");
      expect(queries.filter((q) => q.sql.includes("INSERT INTO AnsibleForms.`approval_decisions`"))).toHaveLength(1);
      expect(insert().vars.slice(1, 6)).toEqual([42, "Deploy", "Go live", result, 0]);
    }
  });

  it("is not kept when another decided it a moment before", async () => {
    for (const act of ["approve", "reject"]) {
      waiting(approval);
      vi.spyOn(Job, "transitionStatus").mockResolvedValue(null);
      await expect(Job[act](user, 42)).rejects.toThrow("no longer awaiting");
    }
    expect(insert()).toBeUndefined();
  });

  it("that waits for more approvers is not kept yet", async () => {
    waiting({ ...approval, required: 2 });
    answers = [["COUNT(DISTINCT", [{ approvals: 1 }]]];
    expect(await Job.approve(user, 42)).toMatchObject({ waiting: true });
    expect(insert()).toBeUndefined();
  });

  it("of several stages is kept a stage each", async () => {
    const stages = ["Lead", "Ops"].map((title, index) => ({ index, title, roles: ["admin"] }));
    waiting({ title: "Go live", stages, current: { ...stages[0], round: "s1", asked }, passed: [] });
    answers = [["SET approval=?", { affectedRows: 1 }]];
    expect(await Job.approve(user, 42)).toMatchObject({ waiting: true, stage: 2 });
    expect(insert().vars[3]).toContain("Lead");
  });

  it("that timed out is kept as such", async () => {
    const expired = { ...approval, timeout: 90, onTimeout: "reject", expires: "2026-12-29T10:00:00.000Z" };
    answers = [["SELECT id, form, job_type, approval", [{ id: 42, form: "Deploy", job_type: "ansible", approval: JSON.stringify(expired) }]]];
    vi.spyOn(Job, "transitionStatus").mockResolvedValue({ affectedRows: 1 });
    expect(await Job.expireApprovals(now)).toBe(1);
    expect(insert().vars).toEqual([now, 42, "Deploy", "Go live", "reject", 1, null, null, null, 90]);
  });
});

describe("the approvals of a period", () => {
  const admin = { username: "root", type: "local", roles: ["admin"], options: { showAllJobLogs: true } };

  it("are listed, the last ones, and say when there are more", async () => {
    answers = [["SELECT d.id", Array.from({ length: MAX_ROWS + 1 }, (_, id) => ({ id, timed_out: 1, job_exists: 0 }))]];
    const read = await describeApprovals(admin, "2026-12-01T00:00:00.000Z", "2026-12-02T00:00:00.000Z");
    expect(read.more).toBe(true);
    expect(read.approvals).toHaveLength(MAX_ROWS);
    expect(read.approvals[0]).toEqual({ id: 0, timed_out: true, job_exists: false });
  });

  it("are those of the jobs the caller may see", async () => {
    await describeApprovals({ username: "ann", type: "local", roles: ["dev"], options: {} });
    const list = queries.find((q) => q.sql.includes("SELECT d.id"));
    expect(list.sql).toContain("j.user=?");
    expect(list.vars).toHaveLength((list.sql.match(/\?/g) || []).length);
    expect(await decisionsKeptSince(admin)).toBe(null);
  });
});
