// Approval stages (lib/approvalStages.js) : an approval may run in order through several stages,
// each with its own approvers (roles, groups, users), its own quorum and its own timeout. The
// quorum of the stage running reached, the next one starts ; the last one reached, the job runs
// on. A reject in any stage ends it ; a timeout decides its own stage only. Who approved a stage
// approves no later one unless the approval allows it (allowSameApprover). A job of several
// stages keeps its approvers in current, with roles [] at the top, so a node of an older version
// lets nobody but an admin vote on it. An approval of one stage keeps today's shape, and may name
// groups and users beside its roles.
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ------------------------------------------------------------------
// the votes and the jobs, in memory
// ------------------------------------------------------------------
let votes = [];
let jobs = new Map();
let waiting = [];
// the approval delegations and the directory users the delegates' checks read
let delegations = [];
let directory = [];
const sent = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      sent.push({ sql, params });
      if (sql.startsWith("INSERT INTO AnsibleForms.`approval_votes`")) {
        const row = params;
        if (votes.some((v) => v.job_id === row.job_id && v.round === row.round && v.user === row.user && v.user_type === row.user_type)) {
          throw Object.assign(new Error("Duplicate entry"), { code: "ER_DUP_ENTRY" });
        }
        votes.push({ ...row });
        return { affectedRows: 1 };
      }
      if (/^SELECT COUNT\(DISTINCT COALESCE\(on_behalf_of, CONCAT\(user_type, '\/', `user`\)\)\) AS approvals/.test(sql)) {
        const [job, round] = params;
        return [{ approvals: new Set(votes.filter((v) => v.job_id === job && v.round === round && v.vote === "approve").map((v) => v.on_behalf_of || `${v.user_type}/${v.user}`)).size }];
      }
      if (/^SELECT COUNT\(\*\) AS n FROM AnsibleForms\.`approval_votes` WHERE job_id = \? AND round IN \(\?\)/.test(sql)) {
        const [job, rounds, who] = params;
        return [{ n: votes.filter((v) => v.job_id === job && rounds.includes(v.round) && v.vote === "approve" && (who.includes(`${v.user_type}/${v.user}`) || who.includes(v.on_behalf_of))).length }];
      }
      if (/^SELECT `user`, user_type, on_behalf_of FROM AnsibleForms\.`approval_votes` WHERE job_id = \? AND round = \?/.test(sql)) {
        const [job, round, person] = params;
        return votes.filter((v) => v.job_id === job && v.round === round && (v.on_behalf_of || `${v.user_type}/${v.user}`) === person).slice(0, 1);
      }
      if (/FROM AnsibleForms\.`approval_delegations` WHERE delegate_to = \?/.test(sql)) {
        const [me, day] = params;
        return delegations.filter((d) => d.delegate_to === me && d.start <= day && d.end >= day).map((d) => ({ user: d.user }));
      }
      if (/FROM AnsibleForms\.`directory_users` WHERE type = \? AND username = \?/.test(sql)) {
        const [type, username] = params;
        const u = directory.find((d) => d.type === type && d.username === username);
        return u ? [{ groups: JSON.stringify(u.groups), blocked: u.blocked ? 1 : 0 }] : [];
      }
      if (/^UPDATE AnsibleForms\.`jobs` SET approval=\? WHERE id=\? AND status='approve' AND JSON_VALID\(approval\) AND JSON_UNQUOTE/.test(sql)) {
        const [text, id, round] = params;
        const job = jobs.get(Number(id));
        const kept = job && JSON.parse(job.approval);
        if (!job || job.status !== "approve" || kept?.current?.round !== round) return { affectedRows: 0 };
        job.approval = text;
        return { affectedRows: 1 };
      }
      if (/^SELECT id, form, job_type, approval, extravars, credentials FROM AnsibleForms\.`jobs` WHERE status='approve'/.test(sql)) return waiting;
      if (/^SELECT id, approval FROM AnsibleForms\.`jobs` WHERE status='approve'/.test(sql)) return waiting;
      return [];
    },
  },
}));

const stages = await import("../src/lib/approvalStages.js");
const { default: ApprovalVote } = await import("../src/models/approvalVote.model.js");
const { default: Job } = await import("../src/models/job.model.js");

const newRound = (a, now) => ApprovalVote.newRound(a, now);
const user = (username, extra = {}) => ({ username, type: "ldap", roles: ["default"], groups: [], options: {}, ...extra });
const lead = user("anna", { roles: ["default", "team-leads"] });
const maria = user("maria");
const peter = user("peter", { groups: ["ldap/DBA Team"] });
const sam = user("sam", { groups: ["ldap/DBA Team"] });
const admin = { username: "admin", type: "local", roles: ["admin"], groups: [], options: {} };

// the form's approval of the plan : the team lead, then 2 of the DBAs
const FORM_APPROVAL = {
  title: "Production database change",
  message: "Change $(db)?",
  channels: ["dba-approvals"],
  stages: [
    { title: "Team lead", roles: ["team-leads"], timeout: 86400, onTimeout: "reject" },
    { title: "DBAs", groups: ["ldap/DBA Team"], users: ["ldap/maria"], required: 2, channels: ["dba-oncall"] },
  ],
};

/**
 * A job waiting on an approval, kept in memory as the database would.
 *
 * Args:
 *   id (number): the job.
 *   approval (object): the approval as the form writes it.
 *   over (object): what else the row says.
 *
 * Returns:
 *   object: the row.
 */
function waitingJob(id, approval, over = {}) {
  const row = { id, form: "Change DB", status: "approve", job_type: "ansible", user: "owner", user_type: "local", counter: 3, extravars: "{}", credentials: "{}", ...over, approval: JSON.stringify(stages.startApproval(approval, newRound)) };
  jobs.set(id, row);
  return row;
}

beforeEach(() => {
  votes = [];
  jobs = new Map();
  waiting = [];
  sent.length = 0;
  vi.restoreAllMocks();
  vi.spyOn(Job, "findById").mockImplementation(async (u, id) => ({ ...jobs.get(Number(id)) }));
  vi.spyOn(Job, "printJobOutput").mockResolvedValue();
  vi.spyOn(Job, "lastOrder").mockResolvedValue(10);
  vi.spyOn(Job, "continue").mockResolvedValue({ id: 1 });
  vi.spyOn(Job, "transitionStatus").mockResolvedValue(true);
  vi.spyOn(Job, "sendEventNotification").mockResolvedValue();
  vi.spyOn(Job, "sendApprovalNotification").mockResolvedValue();
});

// ===========================================================================
// THE TESTS
// ===========================================================================

describe("what a job keeps", () => {
  test("one stage : today's shape, a round of its own, its groups and users matched as roles match them", () => {
    const kept = stages.startApproval({ message: "Go?", roles: ["ops"], groups: ["entraid/Ops"], users: ["local/bob"] }, newRound);
    expect(kept).toMatchObject({ roles: ["ops"], groups: ["azuread/Ops"], users: ["local/bob"] });
    expect(kept.round).toMatch(/^[0-9a-f-]{36}$/);
    expect(kept).not.toHaveProperty("current");
  });

  test("several stages : roles [] at its top, the first stage running with its round and expiry", () => {
    const now = new Date("2026-12-21T10:00:00Z");
    const kept = stages.startApproval(FORM_APPROVAL, newRound, now);
    expect(kept.roles).toEqual([]);
    expect(kept).not.toHaveProperty("round");
    expect(kept).not.toHaveProperty("expires");
    expect(kept.stages).toHaveLength(2);
    expect(kept.current).toMatchObject({ index: 0, title: "Team lead", roles: ["team-leads"], required: 1, timeout: 86400, onTimeout: "reject" });
    expect(kept.current.expires).toBe("2026-12-22T10:00:00.000Z");
    expect(kept.passed).toEqual([]);
  });

  test("currentOf reads either shape", () => {
    expect(stages.currentOf({ roles: ["ops"], required: 2, round: "r" })).toMatchObject({ index: 0, count: 1, staged: false, roles: ["ops"], required: 2, round: "r" });
    const kept = stages.startApproval(FORM_APPROVAL, newRound);
    expect(stages.currentOf(kept)).toMatchObject({ index: 0, count: 2, staged: true, title: "Team lead" });
    expect(stages.currentOf(null)).toBeNull();
  });

  test("the next stage : a round of its own, the one that passed remembered ; none after the last", () => {
    const kept = stages.startApproval(FORM_APPROVAL, newRound);
    const next = stages.nextStage(kept);
    expect(next.current).toMatchObject({ index: 1, title: "DBAs", groups: ["ldap/DBA Team"], users: ["ldap/maria"], required: 2 });
    expect(next.current.round).not.toBe(kept.current.round);
    expect(next.passed).toEqual([expect.objectContaining({ index: 0, round: kept.current.round, how: "approved" })]);
    expect(stages.passedRounds(next)).toEqual([kept.current.round]);
    expect(stages.nextStage(next)).toBeNull();
    expect(stages.nextStage({ roles: ["x"], round: "r" })).toBeNull();
  });
});

describe("who may vote in a stage", () => {
  const dbas = stages.currentOf(stages.nextStage(stages.startApproval(FORM_APPROVAL, newRound)));

  test("one of its roles, in one of its groups, or one of its users ; an admin always", () => {
    expect(stages.mayApprove(peter, dbas)).toBe(true);
    expect(stages.mayApprove(maria, dbas)).toBe(true);
    expect(stages.mayApprove(lead, dbas)).toBe(false);
    expect(stages.mayApprove(admin, dbas)).toBe(true);
    expect(stages.mayApprove(null, dbas)).toBe(false);
  });

  test("Entra ID members match by either prefix, as in roles", () => {
    const view = stages.currentOf(stages.startApproval({ message: "x", groups: ["entraid/Ops"] }, newRound));
    expect(stages.mayApprove(user("e", { type: "azuread", groups: ["azuread/Ops"] }), view)).toBe(true);
  });

  test("the SQL : its roles, groups and itself, at the approval's top and in its current stage", () => {
    const { sql, params } = stages.approverSql(peter, "j.");
    expect(sql).toMatch(/^\(j\.status='approve' AND JSON_VALID\(j\.approval\) AND \(/);
    expect(sql).toMatch(/'\$\.current\.groups'/);
    expect(params).toEqual(["default", "default", "ldap/DBA Team", "ldap/DBA Team", "ldap/peter", "ldap/peter"]);
    expect(stages.approverSql({ roles: [] })).toEqual({ sql: "0", params: [] });
  });
});

describe("running through the stages", () => {
  test("the team lead approves stage 1 : stage 2 starts, said and notified ; the job keeps waiting", async () => {
    waitingJob(1, FORM_APPROVAL);
    await expect(Job.approve(lead, 1, "ok")).resolves.toEqual({ id: 1, waiting: true, stage: 2, stages: 2 });
    const kept = JSON.parse(jobs.get(1).approval);
    expect(kept.current).toMatchObject({ index: 1, title: "DBAs" });
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [approved by anna, stage 1 of 2, Team lead] ok", "stdout", 1, 11);
    expect(Job.printJobOutput).toHaveBeenCalledWith("Approval stage 2 of 2 (DBAs) started: ldap/DBA Team, ldap/maria (2 needed)", "stdout", 1, 11);
    // its notification names the stage and goes to its own channels
    expect(Job.sendApprovalNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Production database change: DBAs (stage 2 of 2)", channels: ["dba-oncall"] }), {}, 1);
    expect(Job.continue).not.toHaveBeenCalled();
    expect(Job.sendEventNotification).not.toHaveBeenCalled();
    // the vote kept by stage 1's round, its title naming the stage
    expect(votes[0]).toMatchObject({ user: "anna", title: "Production database change: Team lead (stage 1 of 2)" });
  });

  test("stage 2 needs 2 : the first DBA counted, the second runs the job ; the approve event once, at the end", async () => {
    waitingJob(1, FORM_APPROVAL);
    await Job.approve(lead, 1);
    await expect(Job.approve(peter, 1)).resolves.toEqual({ id: 1, waiting: true, approvals: 1, required: 2 });
    expect(Job.printJobOutput).toHaveBeenLastCalledWith("changed: [approved by peter, stage 2 of 2, DBAs, 1 of 2]", "stdout", 1, 11);
    expect(Job.continue).not.toHaveBeenCalled();
    await Job.approve(maria, 1);
    expect(Job.continue).toHaveBeenCalledTimes(1);
    expect(Job.continue).toHaveBeenCalledWith(expect.objectContaining({ progress: { count: 2, required: 2, place: "stage 2 of 2, DBAs" } }));
    expect(Job.sendEventNotification).toHaveBeenCalledTimes(1);
    expect(Job.sendEventNotification).toHaveBeenCalledWith(1, "approve", maria);
  });

  test("a stage's approver only : a DBA can't vote in stage 1, nor the lead in stage 2", async () => {
    waitingJob(1, FORM_APPROVAL);
    await expect(Job.approve(peter, 1)).rejects.toMatchObject({ name: "AccessDeniedError" });
    await expect(Job.reject(peter, 1)).rejects.toMatchObject({ name: "AccessDeniedError" });
    await Job.approve(lead, 1);
    await expect(Job.approve(lead, 1)).rejects.toMatchObject({ name: "AccessDeniedError" });
  });

  test("a reject in stage 2 ends it, said with its stage", async () => {
    waitingJob(1, FORM_APPROVAL);
    await Job.approve(lead, 1);
    await Job.approve(peter, 1);
    await Job.reject(sam, 1, "not tonight");
    expect(Job.transitionStatus).toHaveBeenCalledWith(1, ["approve"], expect.objectContaining({ status: "rejected" }));
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [rejected by sam, stage 2 of 2, DBAs] not tonight", "stderr", 1, 4);
    expect(Job.continue).not.toHaveBeenCalled();
  });

  test("four eyes across the stages : who approved stage 1 is refused in stage 2", async () => {
    const both = { ...FORM_APPROVAL, stages: [{ title: "Leads", roles: ["team-leads"] }, { title: "Leads again", roles: ["team-leads"] }] };
    waitingJob(1, both);
    await Job.approve(lead, 1);
    await expect(Job.approve(lead, 1)).rejects.toMatchObject({ name: "AccessDeniedError", code: "SAME_APPROVER" });
  });

  test("allowSameApprover lets them", async () => {
    const both = { ...FORM_APPROVAL, allowSameApprover: true, stages: [{ title: "Leads", roles: ["team-leads"] }, { title: "Leads again", roles: ["team-leads"] }] };
    waitingJob(1, both);
    await Job.approve(lead, 1);
    await Job.approve(lead, 1);
    expect(Job.continue).toHaveBeenCalledTimes(1);
  });

  test("two last votes at once : the next stage starts once", async () => {
    const two = { ...FORM_APPROVAL, stages: [{ title: "Any", groups: ["ldap/DBA Team"] }, { title: "Lead", roles: ["team-leads"] }] };
    waitingJob(1, two);
    const results = await Promise.all([Job.approve(peter, 1), Job.approve(sam, 1)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(Job.sendApprovalNotification).toHaveBeenCalledTimes(1);
    expect(JSON.parse(jobs.get(1).approval).current.index).toBe(1);
  });

  test("an older node reading a job of several stages : roles [] at its top, so nobody but an admin matches", () => {
    const kept = stages.startApproval(FORM_APPROVAL, newRound);
    // the check of before : approval.roles against the user's roles
    expect(kept.roles.filter((r) => lead.roles.includes(r))).toEqual([]);
    expect(kept).not.toHaveProperty("expires");
  });
});

describe("one stage, with groups and users", () => {
  test("a user named, or in a group named, approves ; others don't", async () => {
    waitingJob(1, { message: "Go?", roles: [], groups: ["ldap/DBA Team"], users: ["ldap/maria"] });
    await expect(Job.approve(lead, 1)).rejects.toMatchObject({ name: "AccessDeniedError" });
    await Job.approve(maria, 1);
    expect(Job.continue).toHaveBeenCalledTimes(1);
    expect(Job.printJobOutput).not.toHaveBeenCalledWith(expect.stringMatching(/stage/), expect.anything(), expect.anything(), expect.anything());
  });

  test("the header's count : the jobs a user may approve, by role, group or name", async () => {
    waiting = [waitingJob(1, { message: "a", roles: [], groups: ["ldap/DBA Team"] }), waitingJob(2, { message: "b", roles: ["team-leads"] }), waitingJob(3, FORM_APPROVAL)];
    expect(await Job.findApprovals(peter)).toBe(1);
    expect(await Job.findApprovals(lead)).toBe(2);
  });
});

describe("timeouts, stage by stage", () => {
  const NOW = new Date("2026-12-22T12:00:00Z");

  test("stage 1 approved by its timeout : stage 2 starts, the job keeps waiting", async () => {
    const approving = { ...FORM_APPROVAL, stages: [{ ...FORM_APPROVAL.stages[0], onTimeout: "approve" }, FORM_APPROVAL.stages[1]] };
    const row = waitingJob(1, approving);
    const kept = JSON.parse(row.approval);
    kept.current.expires = "2026-12-22T11:00:00.000Z";
    row.approval = JSON.stringify(kept);
    waiting = [row];
    await expect(Job.expireApprovals(NOW)).resolves.toBe(1);
    expect(JSON.parse(jobs.get(1).approval).current.index).toBe(1);
    expect(JSON.parse(jobs.get(1).approval).passed[0].how).toBe("timeout");
    expect(Job.continue).not.toHaveBeenCalled();
    expect(Job.transitionStatus).not.toHaveBeenCalled();
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [automatically approved after 86400 seconds]", "stdout", 1, 11);
  });

  test("stage 1 rejected by its timeout : the job ends rejected", async () => {
    const row = waitingJob(1, FORM_APPROVAL);
    const kept = JSON.parse(row.approval);
    kept.current.expires = "2026-12-22T11:00:00.000Z";
    row.approval = JSON.stringify(kept);
    waiting = [row];
    await expect(Job.expireApprovals(NOW)).resolves.toBe(1);
    expect(Job.transitionStatus).toHaveBeenCalledWith(1, ["approve"], expect.objectContaining({ status: "rejected" }));
  });

  test("the sweep finds an expiry in the current stage too", () => {
    const read = sent.length;
    return Job.expireApprovals(NOW).then(() => {
      expect(sent[read].sql).toMatch(/JSON_EXTRACT\(approval, '\$\.current\.expires'\) IS NOT NULL/);
    });
  });
});

describe("a form's approval checked when it is saved", () => {
  test("stages beside approvers at its top", () => {
    expect(stages.approvalProblems({ message: "x", roles: ["a"], stages: [{ roles: ["b"] }] }, "Form 'F'")).toEqual([
      "Form 'F': an approval with stages names its approvers in each stage, not at its top.",
    ]);
  });

  test("a stage without approvers", () => {
    expect(stages.approvalProblems({ message: "x", stages: [{ title: "A" }] }, "Form 'F'")).toEqual([
      "Form 'F', approval stage 1 names no approvers: give it roles, groups or users.",
    ]);
  });

  test("users only, needing more than it names", () => {
    expect(stages.approvalProblems({ message: "x", users: ["local/a"], required: 2 }, "Form 'F'")).toEqual([
      "Form 'F', its approval needs 2 approvers but names only 1 user(s): it could never pass.",
    ]);
    expect(stages.approvalProblems({ message: "x", stages: [{ users: ["local/a", "local/b"], required: 2 }] }, "Form 'F'")).toEqual([]);
  });

  test("one stage naming none stays allowed (only an admin approves it), as before", () => {
    expect(stages.approvalProblems({ message: "x", roles: [] }, "Form 'F'")).toEqual([]);
  });

  test("the form's validation refuses them, its schema takes stages, groups and users", async () => {
    const { default: Form } = await import("../src/models/form.model.js");
    const form = (approval) => ({ name: "F", type: "ansible", playbook: "x.yaml", roles: ["default"], categories: [], fields: [], approval });
    expect(() => Form.validateForm(form(FORM_APPROVAL))).not.toThrow();
    expect(() => Form.validateForm(form({ message: "x", groups: ["ldap/ops"] }))).not.toThrow();
    expect(() => Form.validateForm(form({ message: "x", stages: [{ title: "A" }] }))).toThrow(/names no approvers/);
    expect(() => Form.validateForm(form({ message: "x", stages: [{ roles: ["a"], unknown: 1 }] }))).toThrow();
  });
});
