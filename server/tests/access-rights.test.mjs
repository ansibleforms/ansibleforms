// Settings > Access on its own (showAccessSettings, lib/accessRights.js) : its user changes only the
// users and groups with no more rights than theirs, reads the roles and never saves them, and
// delegates for nobody above them. With every setting (showSettings) nothing here applies.
import { describe, test, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.setConfig({ testTimeout: 30000 });
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ------------------------------------------------------------------
// the roles, the groups and who is in them
// ------------------------------------------------------------------
const roles = [
  { name: "admin", groups: ["local/admins"], users: ["local/root"] },
  // sees everything of the settings
  { name: "managers", groups: ["local/managers", "ldap/managers"], options: { showSettings: true } },
  // opens the forms of the dba role, no option more
  { name: "dba", groups: ["local/dbas"] },
  { name: "helpdesk", groups: ["local/helpdesk"], users: ["local/named"], options: { showAccessSettings: true, showJobs: false } },
  // takes an option away
  { name: "restricted", groups: ["local/restricted"], options: { showLogs: false } },
  { name: "loggers", groups: ["local/loggers"], options: { showLogs: true } },
  { name: "default", options: { allowChat: true } },
];
const groups = { 1: "admins", 2: "managers", 3: "dbas", 4: "helpdesk", 5: "restricted", 6: "loggers", 7: "staff", 8: "x,managers" };
const users = {
  1: { username: "admin", in: [1] },
  2: { username: "manager", in: [7, 2] },
  3: { username: "dana", in: [3] },
  4: { username: "helper", in: [4] },
  5: { username: "plain", in: [7] },
  // no logs together : the restricted group turns them off, the loggers' gives them
  6: { username: "both", in: [5, 6] },
  7: { username: "root", in: [7] },
  8: { username: "comma", in: [8] },
  9: { username: "mate", in: [5] },
};
const rowsOf = (list) => list.flatMap(([id, u]) => u.in.map((g) => ({ id: Number(id), username: u.username, name: groups[g] })));
let configFails = false;
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      if (/SELECT u\.id, u\.username, g\.name/.test(sql)) {
        const all = Object.entries(users);
        return /WHERE u\.id = \?/.test(sql) ? rowsOf(all.filter(([id]) => id == params[0])) : rowsOf(all.filter(([, u]) => u.in.includes(Number(params[0]))));
      }
      if (/FROM AnsibleForms.`users` WHERE id=\?/.test(sql)) return users[params[0]] ? [{ username: users[params[0]].username, group_id: users[params[0]].in[0] }] : [];
      if (/FROM AnsibleForms.`user_groups` WHERE user_id=\?/.test(sql)) return (users[params[0]]?.in.slice(1) || []).map((g) => ({ group_id: g }));
      if (/FROM AnsibleForms.`groups` WHERE id IN/.test(sql)) return params[0].map((id) => ({ id: Number(id), name: groups[id] })).filter((g) => g.name);
      if (/SELECT blocked FROM AnsibleForms.`users`/.test(sql)) return Object.values(users).some((u) => u.username === params[0]) ? [{ blocked: 0 }] : [];
      if (/GROUP_CONCAT/.test(sql)) return Object.values(users).filter((u) => u.username === params[0]).map((u) => ({ groups: u.in.map((g) => groups[g]).join(",") }));
      if (/FROM AnsibleForms.`directory_users`/.test(sql)) return params[1] === "boss" ? [{ groups: '["ldap/managers"]', blocked: 0 }] : params[1] === "joe" ? [{ groups: "[]", blocked: 0 }] : [];
      return [];
    },
  },
}));
vi.mock("../src/models/form.model.js", () => ({
  default: { load: async () => { if (configFails) throw new Error("no config"); return { roles }; } },
}));

const { assertMayTouchAdmin } = await import("../src/lib/adminGrants.js");
const { assertMayDelegateFor, assertUserWithinRights, lockedUsers, lockedDirectoryUsers, withLocked } = await import("../src/lib/accessRights.js");
const { default: User } = await import("../src/models/user.model.js");
const signedIn = (name, inGroups) => ({ headers: {}, user: { user: { username: name, type: "local", ...User.rolesAndOptionsFrom(roles, inGroups, `local/${name}`) } } });
const helper = signedIn("helper", ["local/helpdesk"]);
const manager = signedIn("manager", ["local/managers"]);

const REFUSED = /more rights than your own/;
const refused = (change, req = helper) => expect(assertMayTouchAdmin(req, change)).rejects.toThrow(REFUSED);
const allowed = (change, req = helper) => expect(assertMayTouchAdmin(req, change)).resolves.toBeUndefined();

describe("the users and the groups, with only Settings > Access", () => {
  test("a user with no more rights is changed, and put in a group that gives none", async () => {
    await allowed({ userId: 5, groupIds: [7] });
    await allowed({ userId: 4 });
    await allowed({ username: "new", groupIds: [4] });
    await allowed({ groupId: 4, groupName: "desk" });
    // the staff has a manager in it : its description is changed, its name is not
    await allowed({ groupId: 7, groupName: "staff" });
    await refused({ groupId: 7, groupName: "people" });
  });

  test("what everyone has is no right more, though their own role turns it off", async () => {
    // the help desk does not see the jobs, a plain user does
    expect(helper.user.user.options.showJobs).toBe(false);
    await allowed({ userId: 5 });
  });

  test("a user with an option they do not have, through any of their groups", async () => {
    await refused({ userId: 2 });
  });

  test("a user whose role opens other forms", async () => {
    await refused({ userId: 3 });
  });

  test("an account named by a role", async () => {
    await expect(assertMayTouchAdmin(helper, { userId: 7 })).rejects.toThrow(/Only an admin/);
    // named in a role of no more rights than theirs
    await allowed({ username: "named", groupIds: [7] });
  });

  test("a group that gives more : nobody is put in it, themselves neither, and it is not changed", async () => {
    await refused({ userId: 4, groupIds: [2] });
    await refused({ username: "new", groupIds: [3] });
    await refused({ groupId: 2 });
    await refused({ groupName: "managers" });
  });

  test("a group whose name holds one that gives more, as the sign-in splits it", async () => {
    await refused({ groupName: "y,managers" });
    await refused({ userId: 5, groupIds: [8] });
    await refused({ userId: 8 });
  });

  test("a user a group holds back : leaving it would give them more", async () => {
    expect(User.rolesAndOptionsFrom(roles, ["local/restricted", "local/loggers"], "local/both").options.showLogs).toBe(false);
    await refused({ userId: 6 });
  });

  test("a group that holds one back is not renamed, whatever it gives itself", async () => {
    const role = roles.find((r) => r.name === "restricted");
    const name = role.name;
    // its role known to the help desk : only the member it holds back is above them
    const both = signedIn("helper", ["local/helpdesk", "local/restricted"]);
    expect(both.user.user.roles).toContain(name);
    await allowed({ userId: 9 }, both);
    await refused({ groupId: 5, groupName: "renamed" }, both);
  });

  test("the roles cannot be read : nothing is changed", async () => {
    configFails = true;
    await expect(assertMayTouchAdmin(helper, { userId: 5 })).rejects.toThrow();
    configFails = false;
  });

  test("with every setting : as before, all but the admins", async () => {
    await allowed({ userId: 3, groupIds: [3] }, manager);
    await expect(assertMayTouchAdmin(manager, { userId: 1 })).rejects.toThrow(/Only an admin/);
  });
});

describe("the LDAP and SSO users", () => {
  test("one with more rights by a group, or an admin at their last sign-in, is refused", async () => {
    await expect(assertUserWithinRights(helper, "ldap/boss", ["ldap/managers"])).rejects.toThrow(REFUSED);
    await expect(assertUserWithinRights(helper, "ldap/joe", [], ["admin"])).rejects.toThrow(REFUSED);
    await expect(assertUserWithinRights(helper, "ldap/joe", ["ldap/none"], ["default"])).resolves.toBeUndefined();
    await expect(assertUserWithinRights(manager, "ldap/boss", ["ldap/managers"])).resolves.toBeUndefined();
  });
});

describe("the delegations : the approvals of a user are their rights", () => {
  test("for a user above them, or one the app does not know : refused, before and after a change", async () => {
    for (const refs of [["local/manager"], ["local/plain", "local/manager"], ["ldap/boss"], ["ldap/unknown"], ["local/nobody"]]) {
      await expect(assertMayDelegateFor(helper, refs)).rejects.toThrow(REFUSED);
    }
  });
  test("for the others : allowed", async () => {
    await expect(assertMayDelegateFor(helper, ["local/plain", null, "ldap/joe"])).resolves.toBeUndefined();
    await expect(assertMayDelegateFor(manager, ["local/admin"])).resolves.toBeUndefined();
  });
});

describe("the lists say which are locked", () => {
  const list = Object.entries(users).map(([id, u]) => ({ id: Number(id), username: u.username, group_ids: u.in }));
  const groupList = Object.entries(groups).map(([id, name]) => ({ id: Number(id), name }));
  const lockedNames = (rows) => rows.filter((r) => r.locked).map((r) => r.username || r.name);

  test("the users and the groups above them, as the server refuses them", async () => {
    expect(lockedNames(await lockedUsers(helper, list, groupList))).toEqual(["admin", "manager", "dana", "both", "root", "comma", "mate"]);
    expect(lockedNames(await withLocked(helper, groupList, (g, limits) => limits.mayGroup(g.name)))).toEqual(["admins", "managers", "dbas", "restricted", "loggers", "x,managers"]);
    const rows = [{ source: "ldap", username: "boss" }, { source: "ldap", username: "joe" }];
    expect(lockedNames(await lockedDirectoryUsers(helper, rows, [{ type: "ldap", username: "Boss", groups: ["ldap/managers"], roles: [] }]))).toEqual(["boss"]);
  });

  test("none with every setting", async () => {
    expect(await lockedUsers(manager, list, groupList)).toBe(list);
  });
});

describe("what the option opens", () => {
  const app = readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
  const guardOf = (mount) => app.split("\n").find((l) => l.includes(`\`/api/v2/${mount}\``))?.match(/Middleware\.(\w+)/)?.[1];

  test("the users, the groups, the delegations and the disclaimer ; never LDAP nor SSO", () => {
    for (const mount of ["user", "group", "directory", "approvaldelegation", "disclaimersettings", "disclaimerversion", "disclaimeracceptance"]) {
      expect(guardOf(mount), mount).toBe("checkAccessMiddleware");
    }
    for (const mount of ["ldap", "ldapdirectory", "oauth2"]) expect(guardOf(mount), mount).toBe("checkSettingsMiddleware");
  });

  test("the roles are read, never saved", async () => {
    const routes = readFileSync(new URL("../src/routes/v2/settings.routes.js", import.meta.url), "utf8");
    expect(routes).toMatch(/get\('\/config', Middleware\.checkAccessMiddleware/);
    for (const write of ["put\\('/config'", "put\\('/importConfig'", "put\\('/exportConfig'"]) expect(routes).toMatch(new RegExp(`${write}, Middleware\\.checkSettingsMiddleware`));
    const { rolesOnly } = await import("../src/controllers/v2/settings.controller.js");
    expect(rolesOnly("constants:\n  password: secret\nroles:\n  - name: ops\n")).toBe("roles:\n  - name: ops\n");
    expect(rolesOnly("{ not yaml")).toBe("roles: []\n");
  });
});
