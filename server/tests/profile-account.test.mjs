// lib/profileAccount.js : Profile > Account's rows - the signed-in user's own row, groups and
// roles, as the Users, Groups and Roles lists count them, never another user's.
import { test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";

var config = {};
var users = [];
var groups = [];
var seen = [];
vi.mock("../src/models/form.model.js", () => ({ default: { load: async () => config } }));
var updates = [];
var descriptions = [];
vi.mock("../src/models/user.model.js", () => ({
  default: {
    findAll: async () => users,
    findByUsername: async (name) => users.find((u) => u.username === name) || null,
    update: async (data, id) => {
      updates.push([data, id]);
      Object.assign(users.find((u) => u.id === id), data);
    },
  },
}));
vi.mock("../src/models/group.model.js", () => ({ default: { findAll: async () => groups } }));
vi.mock("../src/models/directoryUser.model.js", () => ({
  default: {
    findAll: async () => seen,
    find: async (type, username) => seen.find((u) => u.type === type && u.username.toLowerCase() === username.toLowerCase()) || null,
    setDescription: async (type, username, description) => {
      descriptions.push([type, username, description]);
      const row = seen.find((u) => u.type === type && u.username.toLowerCase() === username.toLowerCase());
      if (row) row.description = description || null;
    },
  },
}));
// the users repository : none holds anyone here ; the change runs at once
var saved = [];
vi.mock("../src/lib/repoObjects/index.js", () => ({ default: { holding: async (keys, change) => change() } }));
vi.mock("../src/lib/repoObjects/access.js", () => ({
  userBefore: async () => null,
  userSaved: async (before, after) => saved.push([before, after]),
}));
vi.mock("../src/lib/jobCounts.js", () => ({
  withUserJobCounts: async (rows) => rows.map((r) => ({ ...r, stored_job_count: 0, schedule_count: 0 })),
}));
const { accountOf, updateAccount, editableOf } = await import("../src/lib/profileAccount.js");

beforeEach(() => {
  updates = [];
  descriptions = [];
  saved = [];
  config = {
    roles: [
      { name: "admin", description: "All of it", groups: ["local/admins"], users: ["local/admin"] },
      { name: "operators", description: "Runs jobs", groups: ["local/ops", "ldap/ops"], users: ["local/jane"] },
      { name: "auditors", groups: [], users: ["local/other"] },
      { name: "default", groups: [], users: [] },
    ],
  };
  groups = [
    { id: 1, name: "admins", description: "The admins", user_count: 1 },
    { id: 2, name: "ops", description: "Operations", user_count: 2 },
  ];
  users = [
    { id: 1, username: "admin", password: "hash", email: "a@x", group_id: 1, group_ids: [1] },
    { id: 2, username: "bob", password: "hash", group_id: 2, group_ids: [2] },
    { id: 3, username: "jane", password: "hash", group_id: 2, group_ids: [2] },
  ];
  seen = [{ type: "ldap", username: "maria", display_name: "Maria", email: "m@x", groups: ["ldap/ops"], last_login: "2026-12-01" }];
});

test("a local user gets its own row without its password, its groups and its roles", async () => {
  const account = await accountOf({ username: "bob", type: "local", groups: ["local/ops"], roles: ["operators", "default", "public"] });
  expect(account.user.username).toBe("bob");
  expect(account.user.password).toBeUndefined();
  expect(account.user.source).toBe("local");
  // operators through ops, default
  expect(account.user.role_count).toBe(2);
  expect(account.user.stored_job_count).toBe(0);
  expect(account.groups.map((g) => [g.name, g.source, g.user_count, g.role_count])).toEqual([["ops", "local", 2, 1]]);
  expect(account.roles.map((r) => r.name)).toEqual(["operators", "default"]);
});

test("a role counts the users it names and the local users of its local groups once, and its groups", async () => {
  const { roles } = await accountOf({ username: "bob", type: "local", groups: ["local/ops"], roles: ["operators", "default"] });
  const operators = roles.find((r) => r.name === "operators");
  // jane by name and through ops, bob through ops : 2 ; local/ops and ldap/ops : 2 groups
  expect(operators).toMatchObject({ users: 2, groups: 2, description: "Runs jobs", everyone: false });
  // the role everyone has : no counts (all)
  expect(roles.find((r) => r.name === "default")).toMatchObject({ users: null, groups: null, everyone: true });
});

test("only the user's own roles and groups, never the others", async () => {
  const account = await accountOf({ username: "bob", type: "local", groups: ["local/ops"], roles: ["operators"] });
  expect(account.roles.map((r) => r.name)).not.toContain("admin");
  expect(account.groups.map((g) => g.name)).not.toContain("admins");
});

test("an LDAP user gets its directory row and its directory groups, without their members", async () => {
  const account = await accountOf({ username: "Maria", type: "ldap", groups: ["ldap/ops"], roles: ["operators", "default"] });
  expect(account.user).toMatchObject({ source: "ldap", username: "maria", email: "m@x" });
  expect(account.groups).toEqual([
    expect.objectContaining({ id: "ldap/ops", source: "ldap", name: "ops", user_count: 1, role_count: 1 }),
  ]);
  expect(account.groups[0].members).toBeUndefined();
});

test("a directory user not seen yet gets a row from its session", async () => {
  const account = await accountOf({ username: "new", type: "oidc", email: "n@x", groups: [], roles: ["default", "public"] });
  expect(account.user).toMatchObject({ source: "oidc", username: "new", email: "n@x", role_count: 1 });
});

test("a local user no longer there has no row", async () => {
  const account = await accountOf({ username: "gone", type: "local", groups: [], roles: ["default"] });
  expect(account.user).toBeNull();
});

// ------------------------------------------------------------------
// the user's own description and email (PATCH /api/v2/profile/account)
// ------------------------------------------------------------------

test("a local user may change its description and email, a directory user its description only", () => {
  expect(editableOf({ type: "local" })).toEqual({ description: true, email: true });
  expect(editableOf({ type: "ldap" })).toEqual({ description: true, email: false });
});

test("the account says what the user may change, and its own description", async () => {
  users[1].description = "Bob of ops";
  const { user } = await accountOf({ username: "bob", type: "local", groups: [], roles: [] });
  expect(user).toMatchObject({ own_description: "Bob of ops", editable: { description: true, email: true } });
  seen[0].description = "DBA";
  const ldap = await accountOf({ username: "maria", type: "ldap", groups: [], roles: [] });
  expect(ldap.user).toMatchObject({ own_description: "DBA", display_name: "Maria", editable: { email: false } });
});

test("a local user changes its own row, trimmed, and nothing else", async () => {
  const account = await updateAccount({ username: "bob", type: "local" }, { description: " Ops lead ", email: "bob@x.org", group_id: 1, username: "root" });
  expect(updates).toEqual([[{ description: "Ops lead", email: "bob@x.org" }, 2]]);
  expect(account.user.username).toBe("bob");
  expect(saved).toHaveLength(1);
});

test("an empty email or description clears it", async () => {
  await updateAccount({ username: "bob", type: "local" }, { email: "", description: null });
  expect(updates).toEqual([[{ description: "", email: "" }, 2]]);
});

test("refused : nothing to change, a bad email, a value too long, not a string", async () => {
  const me = { username: "bob", type: "local" };
  await expect(updateAccount(me, {})).rejects.toThrow("accountNothingToChange");
  await expect(updateAccount(me, { email: "not-an-address" })).rejects.toThrow("accountEmailInvalid");
  await expect(updateAccount(me, { description: "x".repeat(251) })).rejects.toThrow("accountTooLong");
  await expect(updateAccount(me, { description: 42 })).rejects.toThrow("accountNothingToChange");
  expect(updates).toEqual([]);
});

test("a local user whose row is gone : not found", async () => {
  await expect(updateAccount({ username: "ghost", type: "local" }, { description: "x" })).rejects.toThrow("userNotFound");
});

test("a directory user changes its description in its directory row", async () => {
  const account = await updateAccount({ username: "Maria", type: "ldap" }, { description: "DBA" });
  expect(descriptions).toEqual([["ldap", "Maria", "DBA"]]);
  expect(account.user.own_description).toBe("DBA");
  expect(updates).toEqual([]);
});

test("a directory user's email is its directory's : the same one passes, another is refused", async () => {
  seen[0].email = "m@x.org";
  await updateAccount({ username: "maria", type: "ldap" }, { description: "", email: "m@x.org" });
  expect(descriptions).toEqual([["ldap", "maria", ""]]);
  await expect(updateAccount({ username: "maria", type: "ldap" }, { email: "other@x.org" })).rejects.toThrow("accountEmailFromDirectory");
});

// ─── isEmail : one pass, no regular expression (CodeQL js/polynomial-redos) ─────────────
test('isEmail takes what the users pages take', async () => {
  const { isEmail } = await import('../src/lib/profileAccount.js');
  for (const ok of ['a@b.c', 'maria@example.com', 'x.y@sub.example.org', 'a@b.c.']) expect(isEmail(ok)).toBe(true);
  for (const bad of ['', 'a', 'a@b', '@b.c', 'a@.c', 'a@b.', 'a@@b.c', 'a@b@c.d', 'a b@c.d', 'a@b .c', null, 3]) {
    expect(isEmail(bad)).toBe(false);
  }
});

test('isEmail answers at once on a long crafted value', async () => {
  const { isEmail } = await import('../src/lib/profileAccount.js');
  const start = Date.now();
  expect(isEmail('!@!.' + '!.'.repeat(50000))).toBe(true);
  expect(isEmail('!@' + '!.'.repeat(50000) + ' ')).toBe(false);
  expect(Date.now() - start).toBeLessThan(200);
});
