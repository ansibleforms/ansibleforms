// lib/profileAccount.js : Profile > Account's rows - the signed-in user's own row, groups and
// roles, as the Users, Groups and Roles lists count them, never another user's.
import { test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";

var config = {};
var users = [];
var groups = [];
var seen = [];
vi.mock("../src/models/form.model.js", () => ({ default: { load: async () => config } }));
vi.mock("../src/models/user.model.js", () => ({ default: { findAll: async () => users } }));
vi.mock("../src/models/group.model.js", () => ({ default: { findAll: async () => groups } }));
vi.mock("../src/models/directoryUser.model.js", () => ({ default: { findAll: async () => seen } }));
vi.mock("../src/lib/jobCounts.js", () => ({
  withUserJobCounts: async (rows) => rows.map((r) => ({ ...r, stored_job_count: 0, schedule_count: 0 })),
}));
const { accountOf } = await import("../src/lib/profileAccount.js");

beforeEach(() => {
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
