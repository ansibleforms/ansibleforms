// Approval delegations (models/approvalDelegation.model.js) : a user away hands their approvals
// to another for a while. The delegate votes for them on the jobs whose current stage names them
// (by role, group or name), from the first day to the last : one vote per user and round,
// whoever gives it, said "approved by john, for ldap/maria". Never for the job's launcher, never
// handed on, never while either is blocked or a role of the user turns allowApprovalDelegation off.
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
// the tables, in memory
// ------------------------------------------------------------------
let votes = [];
let jobs = new Map();
let delegations = [];
let directory = [];
let nextId = 1;
const person = (v) => v.on_behalf_of || `${v.user_type}/${v.user}`;
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      if (sql.startsWith("SELECT default_timezone")) return [{ default_timezone: "UTC" }];
      if (sql.startsWith("INSERT INTO AnsibleForms.`approval_votes`")) {
        const row = params;
        const clash = votes.some((v) => v.job_id === row.job_id && v.round === row.round && ((v.user === row.user && v.user_type === row.user_type) || (row.on_behalf_of && v.on_behalf_of === row.on_behalf_of)));
        if (clash) throw Object.assign(new Error("Duplicate entry"), { code: "ER_DUP_ENTRY" });
        votes.push({ on_behalf_of: null, ...row });
        return { affectedRows: 1 };
      }
      if (/^SELECT COUNT\(DISTINCT COALESCE\(on_behalf_of/.test(sql)) {
        const [job, round] = params;
        return [{ approvals: new Set(votes.filter((v) => v.job_id === job && v.round === round && v.vote === "approve").map(person)).size }];
      }
      if (/^SELECT `user`, user_type, on_behalf_of FROM AnsibleForms\.`approval_votes`/.test(sql)) {
        const [job, round, who] = params;
        return votes.filter((v) => v.job_id === job && v.round === round && person(v) === who).slice(0, 1);
      }
      if (/^SELECT `user`, delegate_type, delegate_to FROM AnsibleForms\.`approval_delegations` WHERE `start` <= \? AND `end` >= \?$/.test(sql)) {
        const [day] = params;
        return delegations.filter((d) => d.start <= day && d.end >= day).map((d) => ({ user: d.user, delegate_type: d.delegate_type || "user", delegate_to: d.delegate_to }));
      }
      if (/FROM AnsibleForms\.`approval_delegations` WHERE `end` >= \? ORDER BY `start`$/.test(sql)) {
        return delegations.filter((d) => d.end >= params[0]).map((d) => ({ delegate_type: "user", ...d }));
      }
      if (/FROM AnsibleForms\.`approval_delegations` WHERE `user` = \? AND id <> \?$/.test(sql)) {
        return delegations.filter((d) => d.user === params[0] && d.id !== params[1]);
      }
      if (/FROM AnsibleForms\.`approval_delegations` WHERE id = \?$/.test(sql)) return delegations.filter((d) => d.id === Number(params[0]));
      if (sql.startsWith("INSERT INTO AnsibleForms.`approval_delegations`")) {
        const [user, delegate_type, delegate_to, start, end, comment] = params;
        delegations.push({ id: nextId, user, delegate_type, delegate_to, start, end, comment });
        return { insertId: nextId++ };
      }
      if (/FROM AnsibleForms\.`directory_users` WHERE type = \? AND username = \?$/.test(sql)) {
        const u = directory.find((d) => d.type === params[0] && d.username === params[1]);
        return u ? [{ groups: JSON.stringify(u.groups), blocked: u.blocked ? 1 : 0 }] : [];
      }
      if (/^UPDATE AnsibleForms\.`jobs` SET approval=\? WHERE id=\?/.test(sql)) return { affectedRows: 1 };
      return [];
    },
  },
}));

const { default: ApprovalDelegation, userRef, dayOf, todayIn, problemsOf, overlaps, nameOf, canonical, reaches, roleNamesOf } = await import("../src/models/approvalDelegation.model.js");
const { default: ApprovalVote } = await import("../src/models/approvalVote.model.js");
const { default: Job } = await import("../src/models/job.model.js");
const { default: Form } = await import("../src/models/form.model.js");
const { startApproval, approverSql } = await import("../src/lib/approvalStages.js");

// the roles of the configuration : the DBAs by their LDAP group, the leads who may not delegate
const ROLES = [
  { name: "default", options: {} },
  { name: "dbas", groups: ["ldap/DBA Team"] },
  { name: "no-delegation", users: ["ldap/carl"], options: { allowApprovalDelegation: false } },
];
const john = { username: "john", type: "ldap", roles: ["default"], groups: [], options: {} };
const maria = { username: "maria", type: "ldap", roles: ["default", "dbas"], groups: ["ldap/DBA Team"], options: {} };
const TODAY = todayIn("UTC");

/**
 * A job waiting on an approval, kept in memory.
 *
 * Args:
 *   id (number): the job.
 *   approval (object): the approval as the form writes it.
 *   over (object): what else the row says.
 */
function waitingJob(id, approval, over = {}) {
  jobs.set(id, { id, form: "Change DB", status: "approve", job_type: "ansible", user: "owner", user_type: "local", counter: 3, extravars: "{}", credentials: "{}", ...over, approval: JSON.stringify(startApproval(approval, (a, now) => ApprovalVote.newRound(a, now))) });
}

beforeEach(() => {
  votes = [];
  jobs = new Map();
  nextId = 1;
  directory = [
    { type: "ldap", username: "maria", groups: ["ldap/DBA Team"] },
    { type: "ldap", username: "john", groups: [] },
    { type: "ldap", username: "carl", groups: ["ldap/DBA Team"] },
  ];
  delegations = [{ id: 99, user: "ldap/maria", delegate_to: "ldap/john", start: "2000-01-01", end: "2999-12-31" }];
  vi.restoreAllMocks();
  vi.spyOn(Form, "load").mockResolvedValue({ roles: ROLES });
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

describe("a delegation on its own", () => {
  test("users written type/username, a bare name local, Entra ID as the app stores it", () => {
    expect(userRef("ldap/maria")).toBe("ldap/maria");
    expect(userRef(" bob ")).toBe("local/bob");
    expect(userRef("entraid/jane")).toBe("azuread/jane");
    expect(userRef("")).toBe("");
  });

  test("days as YYYY-MM-DD, real ones only", () => {
    expect(dayOf("2026-12-24")).toBe("2026-12-24");
    expect(dayOf(new Date("2026-12-24T10:00:00Z"))).toBe("2026-12-24");
    expect(dayOf("2026-02-30")).toBe("");
    expect(dayOf("24/12/2026")).toBe("");
  });

  test("today in the app's time zone", () => {
    const late = new Date("2026-12-24T23:30:00Z");
    expect(todayIn("UTC", late)).toBe("2026-12-24");
    expect(todayIn("Europe/Madrid", late)).toBe("2026-12-25");
  });

  test("found by its user and first day ; compared as kept", () => {
    expect(nameOf({ user: "maria", start: "2026-12-24" })).toBe("local/maria from 2026-12-24");
    expect(canonical({ user: "entraid/x", delegate_to: "y", start: "2026-12-24", comment: null })).toEqual({ user: "azuread/x", delegate_type: "user", delegate_to: "local/y", start: "2026-12-24", comment: "" });
  });

  test("refused : to oneself, the last day first, days missing", () => {
    expect(problemsOf(canonical({ user: "ldap/maria", delegate_to: "ldap/maria", start: "2026-12-24", end: "2026-12-20" }))).toEqual([
      "delegate_to: a user cannot delegate to themselves",
      "end: the last day comes before the first",
    ]);
    expect(problemsOf(canonical({ user: "ldap/maria", delegate_to: "ldap/john", start: "", end: "x" }))).toHaveLength(2);
  });

  test("periods meet when they share a day, both ends included", () => {
    expect(overlaps({ start: "2026-12-24", end: "2027-01-06" }, { start: "2027-01-06", end: "2027-01-10" })).toBe(true);
    expect(overlaps({ start: "2026-12-24", end: "2027-01-05" }, { start: "2027-01-06", end: "2027-01-10" })).toBe(false);
  });
});

describe("kept", () => {
  test("a role is one of the app's : another name is refused ; a repository's is kept", async () => {
    delegations = [];
    await expect(ApprovalDelegation.create({ user: "ldap/maria", delegate_type: "role", delegate_to: "nosuchrole", start: "2026-12-24", end: "2027-01-06" })).rejects.toThrow(/no role is named nosuchrole/);
    await expect(ApprovalDelegation.create({ user: "ldap/maria", delegate_type: "role", delegate_to: "dbas", start: "2026-12-24", end: "2027-01-06" })).resolves.toBeGreaterThan(0);
    await expect(ApprovalDelegation.create({ user: "ldap/maria", delegate_type: "role", delegate_to: "nosuchrole", start: "2027-03-01", end: "2027-03-05" }, { fromRepo: true })).resolves.toBeGreaterThan(0);
  });

  test("the role names : sorted, each once, names only", () => {
    expect(roleNamesOf([{ name: "dbas", options: { x: 1 } }, { name: "admin" }, { name: "dbas" }, {}, null])).toEqual(["admin", "dbas"]);
    expect(roleNamesOf(undefined)).toEqual([]);
  });

  test("a second at once for the same user is refused ; one after it is kept", async () => {
    delegations = [];
    await ApprovalDelegation.create({ user: "ldap/maria", delegate_to: "ldap/john", start: "2026-12-24", end: "2027-01-06" });
    await expect(ApprovalDelegation.create({ user: "ldap/maria", delegate_to: "ldap/peter", start: "2027-01-01", end: "2027-01-10" })).rejects.toThrow(/already delegates from 2026-12-24 to 2027-01-06/);
    await expect(ApprovalDelegation.create({ user: "ldap/maria", delegate_to: "ldap/peter", start: "2027-03-01", end: "2027-03-05" })).resolves.toBeGreaterThan(0);
  });

  test("a user whose roles turn it off cannot delegate ; a repository's is kept, and votes for nobody", async () => {
    delegations = [];
    await expect(ApprovalDelegation.create({ user: "ldap/carl", delegate_to: "ldap/john", start: "2026-12-24", end: "2027-01-06" })).rejects.toThrow(/do not allow delegating/);
    await ApprovalDelegation.create({ user: "ldap/carl", delegate_to: "ldap/john", start: "2000-01-01", end: "2999-12-31" }, { fromRepo: true });
    expect(await ApprovalDelegation.delegatorsOf(john)).toEqual([]);
  });
});

describe("who a delegate stands in for", () => {
  test("today only, with the user's roles and groups as the app knows them", async () => {
    const [d] = await ApprovalDelegation.delegatorsOf(john);
    expect(d).toMatchObject({ type: "ldap", username: "maria", groups: ["ldap/DBA Team"] });
    expect(d.roles).toContain("dbas");
    delegations[0].end = "2001-01-01";
    expect(await ApprovalDelegation.delegatorsOf(john)).toEqual([]);
  });

  test("nobody while the user or the delegate is blocked", async () => {
    directory[0].blocked = true;
    expect(await ApprovalDelegation.delegatorsOf(john)).toEqual([]);
    directory[0].blocked = false;
    directory[1].blocked = true;
    expect(await ApprovalDelegation.delegatorsOf(john)).toEqual([]);
  });

  test("no chains : what was delegated to maria is not john's", async () => {
    delegations.push({ id: 98, user: "ldap/carl", delegate_to: "ldap/maria", start: "2000-01-01", end: "2999-12-31" });
    expect((await ApprovalDelegation.delegatorsOf(john)).map((d) => d.username)).toEqual(["maria"]);
  });

  test("the jobs a delegate may read and approve : the user's approvers too, in the SQL", async () => {
    const delegators = await ApprovalDelegation.delegatorsOf(john);
    const { params } = approverSql(john, "", delegators);
    expect(params).toEqual(expect.arrayContaining(["dbas", "ldap/DBA Team", "ldap/maria", "ldap/john"]));
  });
});

describe("voting for someone", () => {
  test("the stage names maria, not john : john's vote is hers, said so", async () => {
    waitingJob(1, { message: "Go?", roles: [], groups: ["ldap/DBA Team"] });
    await Job.approve(john, 1, "ok");
    expect(votes[0]).toMatchObject({ user: "john", user_type: "ldap", on_behalf_of: "ldap/maria" });
    expect(Job.continue).toHaveBeenCalledWith(expect.objectContaining({ line: "changed: [approved by john, for ldap/maria] ok" }));
  });

  test("one vote for maria, whoever is first : maria herself is then told", async () => {
    waitingJob(1, { message: "Go?", roles: ["dbas"], required: 2 });
    await Job.approve(john, 1);
    await expect(Job.approve(maria, 1)).rejects.toMatchObject({ name: "ConflictError", code: "ALREADY_VOTED", message: expect.stringMatching(/ldap\/john already voted for ldap\/maria/) });
  });

  test("a user counts once in a quorum, whoever voted for them", async () => {
    waitingJob(1, { message: "Go?", roles: ["dbas"], required: 2 });
    await Job.approve(john, 1);
    expect(await ApprovalVote.approvalsIn(1, JSON.parse(jobs.get(1).approval).round)).toBe(1);
    expect(Job.continue).not.toHaveBeenCalled();
  });

  test("never for the job's launcher", async () => {
    waitingJob(1, { message: "Go?", roles: ["dbas"] }, { user: "maria", user_type: "ldap" });
    await expect(Job.approve(john, 1)).rejects.toMatchObject({ name: "AccessDeniedError" });
  });

  test("a stage naming neither : refused", async () => {
    waitingJob(1, { message: "Go?", roles: ["ops"] });
    await expect(Job.approve(john, 1)).rejects.toMatchObject({ name: "AccessDeniedError" });
  });

  test("a reject for maria ends the job, said so", async () => {
    waitingJob(1, { message: "Go?", roles: ["dbas"] });
    await Job.reject(john, 1, "not now");
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [rejected by john, for ldap/maria] not now", "stderr", 1, 4);
    expect(Job.transitionStatus).toHaveBeenCalledWith(1, ["approve"], expect.objectContaining({ status: "rejected" }));
  });

  test("the header's count : the jobs the user they stand in for may approve", async () => {
    waitingJob(1, { message: "Go?", roles: ["dbas"] });
    vi.spyOn(Job, "findApprovals");
    const db = (await import("../src/models/db.model.js")).default;
    const real = db.do;
    vi.spyOn(db, "do").mockImplementation(async (sql, params) => (sql.startsWith("SELECT id, approval FROM") ? [...jobs.values()] : real(sql, params)));
    expect(await Job.findApprovals(john)).toBe(1);
  });
});

describe("to a group or a role", () => {
  // john in the ops team today ; a role of his own ; maria hands her approvals to them
  const opsJohn = { ...john, groups: ["ldap/Ops"], roles: ["default", "oncall"] };

  test("kept by its type : a group as type/name, a role by its name, no type a user", () => {
    expect(canonical({ user: "ldap/maria", delegate_type: "group", delegate_to: "Ops" })).toMatchObject({ delegate_type: "group", delegate_to: "local/Ops" });
    expect(canonical({ user: "ldap/maria", delegate_type: "Role", delegate_to: " oncall " })).toMatchObject({ delegate_type: "role", delegate_to: "oncall" });
    expect(canonical({ user: "ldap/maria", delegate_to: "bob" })).toMatchObject({ delegate_type: "user", delegate_to: "local/bob" });
  });

  test("refused : an unknown type, a role without a name ; a user may delegate to a group of their own", () => {
    const base = { user: "ldap/maria", start: "2026-12-24", end: "2026-12-31" };
    expect(problemsOf(canonical({ ...base, delegate_type: "team", delegate_to: "x" }))).toEqual(["delegate_type: user, group or role, not team"]);
    expect(problemsOf(canonical({ ...base, delegate_type: "role", delegate_to: "" }))).toEqual(["delegate_to: give the role whose holders approve for them"]);
    expect(problemsOf(canonical({ ...base, delegate_type: "group", delegate_to: "ldap/DBA Team" }))).toEqual([]);
  });

  test("reaches the group's members and the role's holders, as they are now", () => {
    expect(reaches({ delegate_type: "group", delegate_to: "ldap/Ops" }, opsJohn)).toBe(true);
    expect(reaches({ delegate_type: "group", delegate_to: "ldap/Ops" }, john)).toBe(false);
    expect(reaches({ delegate_type: "role", delegate_to: "oncall" }, opsJohn)).toBe(true);
    expect(reaches({ delegate_type: "role", delegate_to: "oncall" }, john)).toBe(false);
    expect(reaches({ delegate_to: "ldap/john" }, john)).toBe(true);
  });

  test("a member of the group stands in for maria, through it ; one who left it no more", async () => {
    delegations = [{ id: 7, user: "ldap/maria", delegate_type: "group", delegate_to: "ldap/Ops", start: "2000-01-01", end: "2999-12-31" }];
    const [d] = await ApprovalDelegation.delegatorsOf(opsJohn);
    expect(d).toMatchObject({ username: "maria", via: "ldap/Ops" });
    expect(await ApprovalDelegation.delegatorsOf(john)).toEqual([]);
  });

  test("maria in the group she delegates to never stands in for herself", async () => {
    delegations = [{ id: 7, user: "ldap/maria", delegate_type: "group", delegate_to: "ldap/DBA Team", start: "2000-01-01", end: "2999-12-31" }];
    expect(await ApprovalDelegation.delegatorsOf(maria)).toEqual([]);
  });

  test("a holder of the role votes for maria, the group or role said in the output and kept with the vote", async () => {
    delegations = [{ id: 7, user: "ldap/maria", delegate_type: "role", delegate_to: "oncall", start: "2000-01-01", end: "2999-12-31" }];
    waitingJob(1, { message: "Go?", roles: ["dbas"] });
    await Job.approve(opsJohn, 1, "ok");
    expect(votes[0]).toMatchObject({ user: "john", on_behalf_of: "ldap/maria", on_behalf_via: "oncall" });
    expect(Job.continue).toHaveBeenCalledWith(expect.objectContaining({ line: "changed: [approved by john (oncall), for ldap/maria] ok" }));
  });

  test("a member's reject for maria, said with the group ; without it, refused", async () => {
    delegations = [{ id: 7, user: "ldap/maria", delegate_type: "group", delegate_to: "ldap/Ops", start: "2000-01-01", end: "2999-12-31" }];
    waitingJob(1, { message: "Go?", roles: ["dbas"] });
    await expect(Job.reject(john, 1, "no")).rejects.toMatchObject({ name: "AccessDeniedError" });
    await Job.reject(opsJohn, 1, "not now");
    expect(Job.printJobOutput).toHaveBeenCalledWith("changed: [rejected by john (ldap/Ops), for ldap/maria] not now", "stderr", 1, 4);
  });

  test("Delegated to me : the delegations to the user's group and role too, never their own", async () => {
    delegations = [
      { id: 7, user: "ldap/maria", delegate_type: "group", delegate_to: "ldap/Ops", start: "2000-01-01", end: "2999-12-31" },
      { id: 8, user: "ldap/carl", delegate_type: "role", delegate_to: "oncall", start: "2000-01-01", end: "2999-12-31" },
      { id: 9, user: "ldap/john", delegate_type: "group", delegate_to: "ldap/Ops", start: "2000-01-01", end: "2999-12-31" },
    ];
    const { mine, toMe } = await ApprovalDelegation.findFor(opsJohn);
    expect(toMe.map((d) => d.id)).toEqual([7, 8]);
    expect(mine.map((d) => d.id)).toEqual([9]);
  });

  test("the header's count : the jobs of the users a member stands in for", async () => {
    delegations = [{ id: 7, user: "ldap/maria", delegate_type: "group", delegate_to: "ldap/Ops", start: "2000-01-01", end: "2999-12-31" }];
    waitingJob(1, { message: "Go?", roles: ["dbas"] });
    const db = (await import("../src/models/db.model.js")).default;
    const real = db.do;
    vi.spyOn(db, "do").mockImplementation(async (sql, params) => (sql.startsWith("SELECT id, approval FROM") ? [...jobs.values()] : real(sql, params)));
    expect(await Job.findApprovals(opsJohn)).toBe(1);
    expect(await Job.findApprovals(john)).toBe(0);
  });

  test("the jobs list says which a member may vote on (approver), for Mine to approve", async () => {
    delegations = [{ id: 7, user: "ldap/maria", delegate_type: "group", delegate_to: "ldap/Ops", start: "2000-01-01", end: "2999-12-31" }];
    waitingJob(1, { message: "Go?", roles: ["dbas"] });
    waitingJob(2, { message: "Go?", roles: ["ops-leads"] });
    const db = (await import("../src/models/db.model.js")).default;
    const real = db.do;
    vi.spyOn(db, "do").mockImplementation(async (sql, params) => (/^SELECT id,form,target,status/.test(sql) ? [...jobs.values()].map((j) => ({ ...j })) : real(sql, params)));
    const rows = await Job.findAll({ ...opsJohn, options: {} }, 10);
    expect(rows.map((r) => [r.id, r.approver])).toEqual([[1, true], [2, false]]);
    const outsider = await Job.findAll({ ...john, options: {} }, 10);
    expect(outsider.map((r) => r.approver)).toEqual([false, false]);
  });

  test("the channels say it too : john (ldap/Ops), for ldap/maria", async () => {
    const { whoOf } = await import("../src/models/approvalMessage.model.js");
    expect(whoOf({ user: "john", on_behalf_of: "ldap/maria", on_behalf_via: "ldap/Ops" })).toMatch(/^john \(ldap\/Ops\).*ldap\/maria/);
  });

  test("the schema : delegate_type and on_behalf_via, on a fresh install and by the 7 patch", () => {
    for (const file of ["src/db/create_schema_and_tables.sql", "src/db/create_approval_delegations_table.sql"]) expect(read(file), file).toMatch(/`delegate_type` varchar\(10\) NOT NULL DEFAULT 'user'/);
    for (const file of ["src/db/create_schema_and_tables.sql", "src/db/create_approval_votes_table.sql"]) expect(read(file), file).toMatch(/`on_behalf_via` varchar\(271\) DEFAULT NULL/);
    const schema = read("src/models/schema.model.js");
    expect(schema).toMatch(/addColumn\("approval_delegations", "delegate_type", "varchar\(10\)", false, "'user'"\)/);
    expect(schema).toMatch(/addColumn\("approval_votes", "on_behalf_via", "varchar\(271\)", true, "NULL"\)/);
    expect(schema).toMatch(/'approval_delegations\.delegate_type'/);
  });
});

describe("the schema, the seed and the repositories", () => {
  test("its table on a fresh install and by the 7 patch ; the vote's on_behalf_of", () => {
    for (const file of ["src/db/create_schema_and_tables.sql", "src/db/create_approval_delegations_table.sql"]) {
      expect(read(file), file).toMatch(/CREATE TABLE `approval_delegations`/);
      expect(read(file), file).toMatch(/UNIQUE KEY `uk_approval_delegations_user_start` \(`user`, `start`\)/);
    }
    for (const file of ["src/db/create_schema_and_tables.sql", "src/db/create_approval_votes_table.sql"]) {
      expect(read(file), file).toMatch(/`on_behalf_of` varchar\(271\) DEFAULT NULL/);
    }
    const schema = read("src/models/schema.model.js");
    expect(schema).toMatch(/addTable\("approval_delegations"/);
    expect(schema).toMatch(/addColumn\("approval_votes", "on_behalf_of"/);
    expect(schema).toMatch(/addColumn\("repositories", "use_for_delegations"/);
  });

  test("the seed's approval_delegations, read through the repositories' type", async () => {
    const { validateSeed } = await import("../src/lib/seed-schema.js");
    const ok = { approval_delegations: { items: [{ user: "ldap/maria", delegate_to: "ldap/john", start: "2026-12-24", end: "2027-01-06", comment: "Holiday" }] } };
    expect(() => validateSeed(ok)).not.toThrow();
    expect(() => validateSeed({ approval_delegations: { items: [{ user: "ldap/maria", delegate_to: "ldap/john", start: "24/12/2026", end: "2027-01-06" }] } })).toThrow();
    expect(read("src/lib/seed.js")).toMatch(/\["approval_delegations", "delegations", "approval delegation"\]/);
  });

  test("controller_approval_delegations: a repository usage of Access, found by user and first day", async () => {
    const { typeOf, fileKeyOf } = await import("../src/lib/repoObjects/types.js");
    expect(typeOf("delegations")).toMatchObject({ flag: "use_for_delegations", category: "access", objects: true, oneOnly: true });
    expect(fileKeyOf("delegations")).toBe("controller_approval_delegations");
    const { default: desc } = await import("../src/lib/repoObjects/delegations.js");
    expect(desc.nameField((k) => ({ user: "ldap/maria", start: "2026-12-24" })[k])).toBe("ldap/maria from 2026-12-24");
  });

  test("delegate_type : before delegate_to in a file, user when left out, an unknown one refused", async () => {
    const { validateSeed } = await import("../src/lib/seed-schema.js");
    const { default: desc } = await import("../src/lib/repoObjects/delegations.js");
    expect(desc.keyOrder.indexOf("delegate_type")).toBe(desc.keyOrder.indexOf("delegate_to") - 1);
    const item = { user: "ldap/maria", delegate_type: "group", delegate_to: "ldap/DBAs", start: "2026-12-24", end: "2027-01-06" };
    expect(() => validateSeed({ approval_delegations: { items: [item] } })).not.toThrow();
    expect(() => validateSeed({ approval_delegations: { items: [{ ...item, delegate_type: "team" }] } })).toThrow();
    const parsed = desc.parseEntry({ user: "ldap/maria", delegate_to: "ldap/john", start: "2026-12-24", end: "2027-01-06" });
    expect(parsed.errors || []).toEqual([]);
    expect(canonical(parsed.object)).toMatchObject({ delegate_type: "user", delegate_to: "ldap/john" });
  });

  test("the role option, on unless a role turns it off", async () => {
    const { applyOptionDefaults } = await import("../src/models/user.model.js");
    const opts = {};
    applyOptionDefaults(opts, false);
    expect(opts.allowApprovalDelegation).toBe(true);
  });

  test("the API : Settings > Access, and the profile's own", () => {
    expect(read("src/app.js")).toMatch(/app\.use\(`\/api\/v2\/approvaldelegation`, cors\(\), authobj, Middleware\.checkSettingsMiddleware/);
    const profile = read("src/routes/v2/profile.routes.js");
    expect(profile).toMatch(/router\.get\('\/delegations'/);
    expect(profile).toMatch(/router\.post\('\/delegations'/);
    expect(profile).toMatch(/router\.delete\('\/delegations\/:id'/);
    expect(TODAY).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
