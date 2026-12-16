// The approval vote trail (models/approvalVote.model.js) : every approve and reject is kept, who,
// which way, when and an optional comment with no length limit of the app's own, as Ascender's
// WorkflowApprovalVote. A vote is kept by the job's id, form and approval title, not linked to the
// job, so it outlives the job's cleanup. Each wait for approval is a round of its own, one vote
// per user in it. A vote is kept only for the approval that decided the job, and a vote the
// database refuses never undoes the decision.
import { describe, test, expect, vi, beforeEach } from "vitest";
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

// ------------------------------------------------------------------
// the table, in memory : its unique key (job, round, user, type) as MariaDB's
// ------------------------------------------------------------------
let votes = [];
let nextId = 1;
const sent = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      sent.push({ sql, params });
      if (sql.startsWith("INSERT INTO AnsibleForms.`approval_votes`")) {
        const row = params;
        if (votes.some((v) => v.job_id === row.job_id && v.round === row.round && v.user === row.user && v.user_type === row.user_type)) {
          throw Object.assign(new Error(`Duplicate entry '${row.job_id}-${row.round}' for key 'uk_approval_votes_round_user'`), { code: "ER_DUP_ENTRY" });
        }
        votes.push({ id: nextId++, created_at: new Date(2026, 11, 16, 10, 0, nextId), ...row });
        return { affectedRows: 1 };
      }
      if (/FROM AnsibleForms\.`approval_votes` WHERE job_id = \? ORDER BY created_at, id$/.test(sql)) {
        return votes.filter((v) => v.job_id === params[0]);
      }
      if (/^SELECT COUNT\(\*\) AS total FROM AnsibleForms\.`approval_votes`/.test(sql)) {
        return [{ total: votes.length }];
      }
      if (/FROM AnsibleForms\.`approval_votes`.* LIMIT \? OFFSET \?$/.test(sql)) {
        const [limit, offset] = params.slice(-2);
        return [...votes].reverse().slice(offset, offset + limit);
      }
      return [];
    },
  },
}));

const { default: ApprovalVote, commentOf, oneLine, voteLine, MAX_PAGE_SIZE } = await import("../src/models/approvalVote.model.js");
const { default: Job } = await import("../src/models/job.model.js");

const approver = { username: "boss", type: "local", roles: ["public", "approvers"], options: {} };
const other = { username: "chief", type: "local", roles: ["public", "approvers"], options: {} };

beforeEach(() => {
  votes = [];
  nextId = 1;
  sent.length = 0;
  vi.restoreAllMocks();
});

describe("a round per wait for approval", () => {
  test("newRound adds a round and the moment it was asked to a copy", () => {
    const approval = { title: "Deploy", roles: ["approvers"] };
    const a = ApprovalVote.newRound(approval);
    const b = ApprovalVote.newRound(approval);
    expect(a).toMatchObject({ title: "Deploy", roles: ["approvers"] });
    expect(a.round).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(a.asked).toISOString()).toBe(a.asked);
    expect(b.round).not.toBe(a.round);
    expect(approval).not.toHaveProperty("round");
  });

  test("every place a job begins to wait stamps one : a form's, a multistep's and its steps', a workflow node's", () => {
    expect(read("src/runners/orchestrator.js")).toMatch(/approval: JSON\.stringify\(ApprovalVote\.newRound\(approval\)\)/);
    const job = read("src/models/job.model.js");
    expect(job).toMatch(/approval: JSON\.stringify\(ApprovalVote\.newRound\(approval\)\)/);
    expect(job).toMatch(/approval: JSON\.stringify\(ApprovalVote\.newRound\(step\.approval\)\)/);
    expect(read("src/models/workflowRun.js")).toMatch(/approval: JSON\.stringify\(ApprovalVote\.newRound\(approval\)\)/);
    // and no wait left without one
    for (const file of ["src/runners/orchestrator.js", "src/models/job.model.js", "src/models/workflowRun.js"]) {
      expect(read(file)).not.toMatch(/approval: JSON\.stringify\((step\.)?approval\)/);
    }
  });
});

describe("keeping a vote", () => {
  const job = { id: 42, form: "Remove VM" };
  const approval = { title: "Remove vm01?", round: "r1" };

  test("who, which way, the job, its form, the approval's title and round, and the comment", async () => {
    const row = await ApprovalVote.record({ job, approval, user: approver, vote: "approve", comment: "Checked the\nbackup" });
    expect(row).toEqual({
      job_id: 42, round: "r1", form: "Remove VM", title: "Remove vm01?",
      user: "boss", user_type: "local", vote: "approve", comment: "Checked the\nbackup",
    });
    expect(await ApprovalVote.forJob(42)).toHaveLength(1);
  });

  test("the comment is optional : empty, blank or not text is none", () => {
    expect(commentOf("")).toBeNull();
    expect(commentOf("   \n")).toBeNull();
    expect(commentOf(undefined)).toBeNull();
    expect(commentOf({ text: "x" })).toBeNull();
    expect(commentOf(" ok ")).toBe(" ok ");
  });

  test("no length limit of the app's own, as Ascender's", async () => {
    const long = "x".repeat(200000);
    const row = await ApprovalVote.record({ job, approval, user: approver, vote: "reject", comment: long });
    expect(row.comment).toHaveLength(200000);
  });

  test("one vote per user and round : the same user again is refused", async () => {
    await ApprovalVote.record({ job, approval, user: approver, vote: "approve" });
    await expect(ApprovalVote.record({ job, approval, user: approver, vote: "reject" })).rejects.toMatchObject({
      name: "ConflictError", code: "ALREADY_VOTED",
    });
  });

  test("another round, another user, or the same name from another directory each vote", async () => {
    await ApprovalVote.record({ job, approval, user: approver, vote: "approve" });
    await ApprovalVote.record({ job, approval: { ...approval, round: "r2" }, user: approver, vote: "approve" });
    await ApprovalVote.record({ job, approval, user: other, vote: "approve" });
    await ApprovalVote.record({ job, approval, user: { ...approver, type: "ldap" }, vote: "approve" });
    expect(votes).toHaveLength(4);
  });

  test("a job that waited before votes were kept : its round is empty", async () => {
    const row = await ApprovalVote.record({ job, approval: { title: "old" }, user: approver, vote: "approve" });
    expect(row.round).toBe("");
  });

  test("a vote is approve or reject", async () => {
    await expect(ApprovalVote.record({ job, approval, user: approver, vote: "maybe" })).rejects.toMatchObject({ name: "BadRequestError" });
  });

  test("the output line : who decided, and the comment on one line", () => {
    expect(voteLine("approve", "boss", null)).toBe("changed: [approved by boss]");
    expect(voteLine("reject", "boss", "Not  now,\nafter the\tfreeze")).toBe("changed: [rejected by boss] Not now, after the freeze");
    expect(oneLine(null)).toBe("");
  });
});

describe("the vote is kept by the approval that decided the job", () => {
  const pending = (over = {}) => ({
    id: 7, form: "f", status: "approve", job_type: "ansible", user: "owner", user_type: "local", counter: 3,
    approval: JSON.stringify({ title: "Go?", roles: ["approvers"], round: "r1" }), ...over,
  });

  beforeEach(() => {
    vi.spyOn(Job, "sendEventNotification").mockResolvedValue();
    vi.spyOn(Job, "printJobOutput").mockResolvedValue();
    vi.spyOn(Job, "lastOrder").mockResolvedValue(10);
  });

  test("an approved job : continued with the comment, then the vote kept", async () => {
    vi.spyOn(Job, "findById").mockResolvedValue(pending());
    vi.spyOn(Job, "continue").mockResolvedValue({ id: 7 });
    await Job.approve(approver, 7, "Looks right");
    expect(Job.continue).toHaveBeenCalledWith(expect.objectContaining({ jobid: 7, comment: "Looks right" }));
    expect(votes).toEqual([expect.objectContaining({ job_id: 7, round: "r1", title: "Go?", user: "boss", vote: "approve", comment: "Looks right" })]);
  });

  test("another approver continued it a moment before : no vote kept for this one", async () => {
    vi.spyOn(Job, "findById").mockResolvedValue(pending());
    vi.spyOn(Job, "continue").mockResolvedValue(undefined);
    await Job.approve(approver, 7, "late");
    expect(votes).toEqual([]);
  });

  test("a workflow's approval node : runs on, the vote kept, the comment in its output", async () => {
    vi.spyOn(Job, "findById").mockResolvedValue(pending({ job_type: "workflow" }));
    vi.spyOn(Job, "transitionStatus").mockResolvedValue(true);
    await Job.approve(approver, 7, "go");
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [approved by boss] go", "stdout", 7, 11);
    expect(votes).toEqual([expect.objectContaining({ vote: "approve", comment: "go" })]);
  });

  test("a workflow decided meanwhile : a conflict, no vote", async () => {
    vi.spyOn(Job, "findById").mockResolvedValue(pending({ job_type: "workflow" }));
    vi.spyOn(Job, "transitionStatus").mockResolvedValue(false);
    await expect(Job.approve(approver, 7, "go")).rejects.toMatchObject({ name: "ConflictError" });
    expect(votes).toEqual([]);
  });

  test("a rejected job : ends rejected, the vote kept with its comment", async () => {
    vi.spyOn(Job, "findById").mockResolvedValue(pending());
    vi.spyOn(Job, "transitionStatus").mockResolvedValue(true);
    await Job.reject(approver, 7, "Not during the freeze");
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [rejected by boss] Not during the freeze", "stderr", 7, 4);
    expect(votes).toEqual([expect.objectContaining({ vote: "reject", comment: "Not during the freeze" })]);
  });

  test("a rejection that lost the race : a conflict, no vote", async () => {
    vi.spyOn(Job, "findById").mockResolvedValue(pending());
    vi.spyOn(Job, "transitionStatus").mockResolvedValue(false);
    await expect(Job.reject(approver, 7)).rejects.toMatchObject({ name: "ConflictError" });
    expect(votes).toEqual([]);
  });

  test("a vote the database refuses : the decision stands", async () => {
    vi.spyOn(Job, "findById").mockResolvedValue(pending());
    vi.spyOn(Job, "transitionStatus").mockResolvedValue(true);
    vi.spyOn(ApprovalVote, "record").mockRejectedValue(new Error("disk full"));
    await expect(Job.reject(approver, 7)).resolves.toBe(true);
  });
});

describe("reading the trail", () => {
  test("a job's votes, oldest first", async () => {
    const job = { id: 9, form: "f" };
    await ApprovalVote.record({ job, approval: { round: "a" }, user: approver, vote: "approve" });
    await ApprovalVote.record({ job, approval: { round: "b" }, user: other, vote: "reject" });
    expect((await ApprovalVote.forJob(9)).map((v) => v.user)).toEqual(["boss", "chief"]);
  });

  test("every vote, newest first, a page at a time, with the total", async () => {
    for (let i = 0; i < 3; i++) await ApprovalVote.record({ job: { id: i, form: "f" }, approval: {}, user: approver, vote: "approve" });
    const page = await ApprovalVote.list({ limit: 2 });
    expect(page.total).toBe(3);
    expect(page.records.map((v) => v.job_id)).toEqual([2, 1]);
  });

  test("the search matches the form, the title, the voter or the comment, its wildcards escaped", async () => {
    await ApprovalVote.list({ search: "50%_off" });
    const q = sent.find((s) => / LIMIT \? OFFSET \?$/.test(s.sql));
    expect(q.sql).toMatch(/\(form LIKE \? OR title LIKE \? OR `user` LIKE \? OR comment LIKE \?\)/);
    expect(q.params.slice(0, 4)).toEqual(Array(4).fill("%50\\%\\_off%"));
  });

  test("a page holds at most the most there is", async () => {
    await ApprovalVote.list({ limit: 100000 });
    const q = sent.find((s) => / LIMIT \? OFFSET \?$/.test(s.sql));
    expect(q.params.slice(-2)).toEqual([MAX_PAGE_SIZE, 0]);
  });

  test("a vote filter that is not one, or a job that is not a number : refused", async () => {
    await expect(ApprovalVote.list({ vote: "maybe" })).rejects.toMatchObject({ name: "BadRequestError" });
    await expect(ApprovalVote.list({ job: "1 OR 1=1" })).rejects.toMatchObject({ name: "BadRequestError" });
  });
});

describe("the table and the endpoints", () => {
  test("created on a fresh install and by the 7 patch, in the schema manifest", () => {
    for (const file of ["src/db/create_schema_and_tables.sql", "src/db/create_approval_votes_table.sql"]) {
      const sql = read(file);
      expect(sql, file).toMatch(/CREATE TABLE `approval_votes`/);
      expect(sql, file).toMatch(/UNIQUE KEY `uk_approval_votes_round_user` \(`job_id`, `round`, `user`, `user_type`\)/);
      expect(sql, file).toMatch(/`comment` mediumtext/);
      // no foreign key : a vote outlives the job's cleanup
      expect(sql.slice(sql.indexOf("CREATE TABLE `approval_votes`")).split(";")[0], file).not.toMatch(/FOREIGN KEY/);
    }
    const schema = read("src/models/schema.model.js");
    expect(schema).toMatch(/addTable\("approval_votes"/);
    expect(schema.match(/'favourite_forms', 'approval_votes'\]/g)).toHaveLength(2);
  });

  test("a job's votes for who sees it ; every vote for who reads the audit log", () => {
    expect(read("src/routes/v2/job.routes.js")).toMatch(/router\.get\('\/:id\/votes', jobControllerv2\.getJobVotes\)/);
    expect(read("src/app.js")).toMatch(/app\.use\(`\/api\/v2\/approval-votes`, cors\(\), authobj, Middleware\.checkAuditMiddleware, approvalVoteRoutesv2\)/);
    const swagger = JSON.parse(read("src/swagger_v2.json"));
    expect(swagger.paths["/job/{id}/votes"].get).toBeTruthy();
    expect(swagger.paths["/approval-votes"].get).toBeTruthy();
    expect(swagger.paths["/job/{id}/approve"].post.requestBody.content["application/json"].schema.properties.comment).toBeTruthy();
  });
});
