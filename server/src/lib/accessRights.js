/******************************************************************/
/*                                                                */
/*  What Settings > Access may be changed with only its own role  */
/*  option (showAccessSettings), without every setting            */
/*  (showSettings). The users and the groups are how rights are   */
/*  given out : whoever puts an account in a group gives it the   */
/*  group's roles, and whoever resets a password signs in as that */
/*  user. So a user with this part alone changes only what has no */
/*  more rights than their own : the roles (the forms they open)  */
/*  and the options that they, or everyone, have.                 */
/*                                                                */
/*  An option is the and of every role of a user, so leaving a    */
/*  group can give rights too (the group's role turned one off).  */
/*  Each group is therefore weighed alone, never only together    */
/*  with the others : a user is within reach when none of their   */
/*  groups, on its own, gives more.                               */
/*                                                                */
/******************************************************************/
import mysql from "../models/db.model.js";
import Errors from "./errors.js";
import i18n from "./i18n.js";
import { memberRefs } from "./directoryTypes.js";
import { hasAllSettings } from "./settingsSections.js";

// a user no role names : what a group gives alone, whoever is in it
const NOBODY = "\u0000";

/**
 * Whether an option is on. allowLogin has no default : the sign-in refuses only false.
 *
 * Args:
 *   options (object): the options of a user.
 *   key (string): the option.
 *
 * Returns:
 *   boolean: true when it is on.
 */
const isOn = (options, key) => (key === "allowLogin" ? options?.[key] !== false : !!options?.[key]);

/**
 * The names a local group counts as at the sign-in, which splits a user's groups at the commas
 * (User.getGroups).
 *
 * Args:
 *   name (string): the group's name.
 *
 * Returns:
 *   string[]: its references, local/<name>.
 */
const localRefs = (name) => [...new Set([String(name), ...String(name).split(",")])].map((n) => `local/${n}`);

/**
 * What a request's user may change on Settings > Access.
 *
 * Args:
 *   req (object): the request (the signed-in user).
 *
 * Returns:
 *   Promise<object|null>: null with every setting (the admin's own checks are lib/adminGrants.js) ;
 *     else { mayUser(ref, groups), mayGroup(name) }, each true when it has no more rights than theirs.
 *
 * Raises:
 *   Error: the roles cannot be read : nothing can be weighed, so nothing is changed.
 */
export async function accessLimits(req) {
  if (hasAllSettings(req)) return null;
  // imported lazily, as lib/adminGrants.js does
  const { default: Form } = await import("../models/form.model.js");
  const { default: User } = await import("../models/user.model.js");
  const base = await Form.load(null, null, null, true);
  if (!Array.isArray(base?.roles)) throw new Error("The roles could not be read");
  const roles = base.roles;
  const me = req?.user?.user || {};
  // what everyone has is no right of anyone's : a new account has it
  const everyone = User.rolesAndOptionsFrom(roles, [], NOBODY);
  const named = new Set(roles.flatMap((r) => memberRefs(r?.users)));
  const weighed = new Map();

  // whether a user in one group (or none) has no more than the request's user, or everyone
  const within = (ref, group) => {
    // most users are named by no role : a group is weighed once for them all
    const who = named.has(ref) ? ref : NOBODY;
    const key = JSON.stringify([who, group]);
    if (!weighed.has(key)) {
      const got = User.rolesAndOptionsFrom(roles, group === null ? [] : [group], who);
      weighed.set(
        key,
        got.roles.every((r) => (me.roles || []).includes(r) || everyone.roles.includes(r)) &&
          Object.keys(got.options).every((k) => !isOn(got.options, k) || isOn(me.options, k) || isOn(everyone.options, k)),
      );
    }
    return weighed.get(key);
  };
  return {
    mayUser: (ref, groups = []) => [null, ...groups].every((g) => within(ref, g)),
    mayGroup: (name) => localRefs(name).every((g) => within(NOBODY, g)),
  };
}

/**
 * The error of a change out of reach.
 *
 * Args:
 *   req (object): the request, for its language.
 *
 * Returns:
 *   Errors.AccessDeniedError: a 403 that says why.
 */
const refusal = (req) => new Errors.AccessDeniedError(i18n.t(req, "resources.moreRightsThanYours"));

/**
 * The local users a condition picks, each with the references of their groups.
 *
 * Args:
 *   where (string): the SQL condition on users (u).
 *   params (any[]): its values.
 *
 * Returns:
 *   Promise<{ref: string, groups: string[]}[]>: the users.
 */
async function localUsers(where, params) {
  const rows = await mysql.do(
    "SELECT u.id, u.username, g.name FROM AnsibleForms.`users` u LEFT JOIN AnsibleForms.`groups` g ON g.id = u.group_id OR g.id IN (SELECT ug.group_id FROM AnsibleForms.`user_groups` ug WHERE ug.user_id = u.id) WHERE " + where,
    params,
  );
  const users = new Map();
  for (const row of rows || []) {
    if (!users.has(row.id)) users.set(row.id, { ref: `local/${row.username}`, groups: [] });
    if (row.name) users.get(row.id).groups.push(...localRefs(row.name));
  }
  return [...users.values()];
}

/**
 * Refuses a change of a local user or group that has, or would get, more rights than the request's
 * user. The change as lib/adminGrants.js assertMayTouchAdmin takes it, which calls this.
 *
 * Args:
 *   req (object): the request (the signed-in user).
 *   change (object): { userId, username, groupIds, groupId, groupName }.
 *
 * Raises:
 *   Errors.AccessDeniedError: it is out of reach.
 */
export async function assertWithinRights(req, { userId, username, groupIds, groupId, groupName } = {}) {
  const limits = await accessLimits(req);
  if (!limits) return;
  const given = (x) => x !== undefined && x !== null && x !== "";
  // step 1 : the user changed, with every group they are in ; or the new one, by its name
  if (given(userId) && !(await localUsers("u.id = ?", [userId])).every((u) => limits.mayUser(u.ref, u.groups))) throw refusal(req);
  if (given(username) && !limits.mayUser(`local/${username}`)) throw refusal(req);
  // step 2 : the groups given, and the group changed
  const ids = [...(groupIds || []), groupId].filter(given).map(Number);
  const rows = ids.length ? (await mysql.do("SELECT id, name FROM AnsibleForms.`groups` WHERE id IN (?)", [ids])) || [] : [];
  if (!rows.every((g) => limits.mayGroup(g.name))) throw refusal(req);
  // step 3 : a group renamed changes the rights of all who are in it (its description does not,
  // and one with users is not deleted)
  const current = given(groupId) ? rows.find((g) => String(g.id) === String(groupId)) : null;
  if (current && given(groupName) && String(groupName) !== current.name) {
    const members = await localUsers("u.group_id = ? OR u.id IN (SELECT m.user_id FROM AnsibleForms.`user_groups` m WHERE m.group_id = ?)", [groupId, groupId]);
    if (!members.every((u) => limits.mayUser(u.ref, u.groups))) throw refusal(req);
  }
  if (given(groupName) && !limits.mayGroup(groupName)) throw refusal(req);
}

/**
 * Refuses a change of a user, local or of a directory, who has more rights than the request's user.
 *
 * Args:
 *   req (object): the request (the signed-in user).
 *   ref (string): the user, type/username.
 *   groups (string[]): the groups they are known in, with their type.
 *   roles (string[]): the roles they had at their last sign-in, when known.
 *
 * Raises:
 *   Errors.AccessDeniedError: they are out of reach.
 */
export async function assertUserWithinRights(req, ref, groups = [], roles = []) {
  const limits = await accessLimits(req);
  if (!limits || limitedUser(req, limits, ref, groups, roles)) return;
  throw refusal(req);
}

/**
 * Whether a user is within reach, the roles of their last sign-in too.
 *
 * Args:
 *   req (object): the request.
 *   limits (object): accessLimits(req).
 *   ref (string): the user, type/username.
 *   groups (string[]): their groups.
 *   roles (string[]): the roles they had at their last sign-in.
 *
 * Returns:
 *   boolean: true when they have no more rights.
 */
function limitedUser(req, limits, ref, groups, roles) {
  const mine = req?.user?.user?.roles || [];
  return limits.mayUser(ref, groups) && !(roles.includes("admin") && !mine.includes("admin"));
}

/**
 * Refuses a delegation of the approvals of a user with more rights than the request's user : made
 * to oneself, it would give their approvals. A user the app does not know has unknown rights.
 *
 * Args:
 *   req (object): the request (the signed-in user).
 *   refs (string[]): the users who delegate, type/username (before and after a change).
 *
 * Raises:
 *   Errors.AccessDeniedError: one of them is out of reach.
 */
export async function assertMayDelegateFor(req, refs) {
  const limits = await accessLimits(req);
  if (!limits) return;
  const { principalOf } = await import("../models/approvalDelegation.model.js");
  for (const ref of new Set(refs.filter(Boolean))) {
    const user = await principalOf(ref);
    if (!user.known || !limits.mayUser(ref, user.groups)) throw refusal(req);
  }
}

/**
 * Marks the rows the request's user may see but not change (locked), for the lists and pages.
 *
 * Args:
 *   req (object): the request.
 *   rows (object[]): the rows.
 *   reach (Function): (row, limits) => boolean or its promise, true when it may be changed.
 *
 * Returns:
 *   Promise<object[]>: the same rows ; those out of reach with locked: true. As they are with
 *     every setting.
 */
export async function withLocked(req, rows, reach) {
  const limits = await accessLimits(req);
  if (!limits) return rows;
  return Promise.all(rows.map(async (row) => (row && !(await reach(row, limits)) ? { ...row, locked: true } : row)));
}

/**
 * The local users with those out of reach marked (withLocked).
 *
 * Args:
 *   req (object): the request.
 *   users (object[]): the users, each { username, group_ids }.
 *   groups (object[]): the local groups, each { id, name }.
 *
 * Returns:
 *   Promise<object[]>: the users.
 */
export function lockedUsers(req, users, groups) {
  const refs = new Map((groups || []).map((g) => [g.id, localRefs(g.name)]));
  return withLocked(req, users, (u, limits) => limits.mayUser(`local/${u.username}`, (u.group_ids || [u.group_id]).flatMap((id) => refs.get(id) || [])));
}

/**
 * The directory users with those out of reach marked (withLocked).
 *
 * Args:
 *   req (object): the request.
 *   rows (object[]): the rows of lib/directoryViews.js, each { source, username }.
 *   seen (object[]): the records of the directory users (DirectoryUser.findAll).
 *
 * Returns:
 *   Promise<object[]>: the rows.
 */
export function lockedDirectoryUsers(req, rows, seen) {
  const keyOf = (type, name) => `${type}/${String(name).toLowerCase()}`;
  const known = new Map((seen || []).map((u) => [keyOf(u.type, u.username), u]));
  return withLocked(req, rows, (row, limits) => {
    const record = known.get(keyOf(row.source, row.username));
    return limitedUser(req, limits, `${row.source}/${record?.username || row.username}`, record?.groups || [], record?.roles || []);
  });
}

export default { accessLimits, assertWithinRights, assertUserWithinRights, assertMayDelegateFor, withLocked, lockedUsers, lockedDirectoryUsers };
