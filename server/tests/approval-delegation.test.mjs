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
      if (/^SELECT `user` FROM AnsibleForms\.`approval_delegations` WHERE delegate_to = \? AND `start` <= \? AND `end` >= \?$/.test(sql)) {
        const [me, day] = params;
        return delegations.filter((d) => d.delegate_to === me && d.start <= day && d.end >= day).map((d) => ({ user: d.user }));
      }
      if (/FROM AnsibleForms\.`approval_delegations` WHERE `user` = \? AND id <> \?$/.test(sql)) {
        return delegations.filter((d) => d.user === params[0] && d.id !== params[1]);
      }
      if (/FROM AnsibleForms\.`approval_delegations` WHERE id = \?$/.test(sql)) return delegations.filter((d) => d.id === Number(params[0]));
      if (sql.startsWith("INSERT INTO AnsibleForms.`approval_delegations`")) {
        const [user, delegate_to, start, end, comment] = params;
        delegations.push({ id: nextId, user, delegate_to, start, end, comment });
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

const { default: ApprovalDelegation, userRef, dayOf, todayIn, problemsOf, overlaps, nameOf, canonical } = await import("../src/models/approvalDelegation.model.js");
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
    expect(canonical({ user: "entraid/x", delegate_to: "y", start: "2026-12-24", comment: null })).toEqual({ user: "azuread/x", delegate_to: "local/y", start: "2026-12-24", comment: "" });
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
