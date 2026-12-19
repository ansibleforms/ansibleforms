"use strict";
// ===========================================================================
// APPROVAL DELEGATIONS
// ===========================================================================
// A user away hands their approvals to another for a while : the delegate may approve or reject
// for them the jobs whose current stage names them (by role, group or name), from the first day
// to the last, both included, in the app's time zone. A user may have several delegations, never
// two at once ; a delegate never hands on what was delegated to them (no chains), and votes for
// nobody when either of them is blocked or when a role of the user turns allowApprovalDelegation
// off.
//
// Users are written type/username, as the roles write them (local/bob, ldap/maria) ; a bare name
// is a local user, entraid/ is azuread/ (lib/directoryTypes.js memberRef). Kept in the
// approval_delegations table ; made in the app (Profile > Approvals, Settings > Access >
// Delegations), by a repository's controller_approval_delegations: (lib/repoObjects/delegations.js)
// or by the config seed's approval_delegations: section, those two read only in the app.

import mysql from "./db.model.js";
import User from "./user.model.js";
import Form from "./form.model.js";
import Errors from "../lib/errors.js";
import logger from "../lib/logger.js";
import { memberRef } from "../lib/directoryTypes.js";

// ===========================================================================
// CONSTANTS
// ===========================================================================

export const TABLE = "AnsibleForms.`approval_delegations`";
const COLUMNS =
  "id, `user`, delegate_to, DATE_FORMAT(`start`, '%Y-%m-%d') AS `start`, DATE_FORMAT(`end`, '%Y-%m-%d') AS `end`, comment, repository, repo_file, created_by";

// the role option that lets a user's approvals be delegated : on unless a role turns it off
export const DELEGATION_OPTION = "allowApprovalDelegation";

// a day as the files and the API write it
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// ===========================================================================
// HELPERS
// ===========================================================================

/**
 * A user as delegations name them : type/username, a bare name being a local user, Entra ID as
 * the app stores it (azuread/).
 *
 * Args:
 *   text (any): the user as written (ldap/maria, bob, entraid/jane).
 *
 * Returns:
 *   string: the user (ldap/maria, local/bob, azuread/jane) ; '' for none.
 */
export function userRef(text) {
  const t = String(text ?? "").trim();
  if (!t) return "";
  return memberRef(t.includes("/") ? t : `local/${t}`);
}

/**
 * A user as delegations name them, from a signed-in user.
 *
 * Args:
 *   user (object): the user, { type, username }.
 *
 * Returns:
 *   string: type/username.
 */
export const refOf = (user) => userRef(`${user?.type || "local"}/${user?.username || ""}`);

/**
 * A day written as the files and the API write it, a date or a text : YYYY-MM-DD.
 *
 * Args:
 *   v (any): the day (a Date, 2026-12-24, 2026-12-24T00:00:00Z).
 *
 * Returns:
 *   string: the day ; '' for none or one that is no day.
 */
export function dayOf(v) {
  if (v === null || v === undefined || v === "") return "";
  if (v instanceof Date) return isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  const text = String(v).trim().slice(0, 10);
  if (!DAY.test(text)) return "";
  const d = new Date(`${text}T00:00:00Z`);
  return isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== text ? "" : text;
}

/**
 * Today in a time zone, as delegations count their days.
 *
 * Args:
 *   timeZone (string|null): the app's time zone (Settings > Appearance > Defaults) ; none : the
 *     server's.
 *   now (Date): the moment.
 *
 * Returns:
 *   string: the day, YYYY-MM-DD.
 */
export function todayIn(timeZone, now = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  }
}

/**
 * Today in the app's time zone.
 *
 * Args:
 *   now (Date): the moment.
 *
 * Returns:
 *   Promise<string>: the day, YYYY-MM-DD.
 */
async function today(now = new Date()) {
  const zone = await mysql
    .do("SELECT default_timezone FROM AnsibleForms.`settings` LIMIT 1")
    .then((rows) => rows?.[0]?.default_timezone || null)
    .catch(() => null);
  return todayIn(zone, now);
}

/**
 * The name a delegation is found by in a repository's files and the seed : its user and its first
 * day, what tells two delegations of a user apart.
 *
 * Args:
 *   d (object): the delegation, { user, start }.
 *
 * Returns:
 *   string: e.g. "ldap/maria from 2026-12-24".
 */
export const nameOf = (d) => `${userRef(d?.user)} from ${dayOf(d?.start)}`;

/**
 * A delegation as it is compared, kept and written : its users as delegations name them, its
 * days as YYYY-MM-DD, no comment as none.
 *
 * Args:
 *   d (object): the delegation as given.
 *
 * Returns:
 *   object: { user, delegate_to, start, end, comment }.
 */
export function canonical(d) {
  const out = { ...d };
  if (d.user !== undefined) out.user = userRef(d.user);
  if (d.delegate_to !== undefined) out.delegate_to = userRef(d.delegate_to);
  if (d.start !== undefined) out.start = dayOf(d.start);
  if (d.end !== undefined) out.end = dayOf(d.end);
  if (d.comment !== undefined) out.comment = d.comment === null ? "" : String(d.comment);
  return out;
}

/**
 * What is wrong with a delegation on its own : its users, its days.
 *
 * Args:
 *   d (object): the delegation (canonical).
 *
 * Returns:
 *   string[]: the problems ; none when it is right.
 */
export function problemsOf(d) {
  const problems = [];
  if (!d.user || !/^[^/]+\/.+/.test(d.user)) problems.push("user: give the user whose approvals are delegated (type/username)");
  if (!d.delegate_to || !/^[^/]+\/.+/.test(d.delegate_to)) problems.push("delegate_to: give the user who approves for them (type/username)");
  if (d.user && d.user === d.delegate_to) problems.push("delegate_to: a user cannot delegate to themselves");
  if (!d.start) problems.push("start: give the first day (YYYY-MM-DD)");
  if (!d.end) problems.push("end: give the last day (YYYY-MM-DD)");
  if (d.start && d.end && d.end < d.start) problems.push("end: the last day comes before the first");
  if (d.comment && d.comment.length > 500) problems.push("comment: 500 characters at most");
  return problems;
}

/**
 * Whether two delegations' periods meet (a day in both).
 *
 * Args:
 *   a (object): a delegation, { start, end }.
 *   b (object): another.
 *
 * Returns:
 *   boolean: true when they share a day.
 */
export const overlaps = (a, b) => a.start <= b.end && b.start <= a.end;

// ===========================================================================
// THE USERS
// ===========================================================================

/**
 * A directory user's groups as their last sign-in kept them (a JSON list).
 *
 * Args:
 *   text (string|null): the kept list.
 *
 * Returns:
 *   string[]: the groups ; none when it is no list.
 */
function keptGroups(text) {
  try {
    const parsed = JSON.parse(text || "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * A user's groups and whether they are blocked, as the app knows them : a local user's from its
 * groups, a directory user's from its last sign-in (directory_users.groups).
 *
 * Args:
 *   ref (string): the user, type/username.
 *
 * Returns:
 *   Promise<{ type, username, groups: string[], blocked: boolean, known: boolean }>
 */
export async function principalOf(ref) {
  const at = ref.indexOf("/");
  const type = ref.slice(0, at);
  const username = ref.slice(at + 1);
  if (type === "local") {
    const rows = await mysql.do("SELECT blocked FROM AnsibleForms.`users` WHERE username = ?", [username]);
    if (!rows?.length) return { type, username, groups: [], blocked: false, known: false };
    const names = await User.groupNames(username);
    const groups = String(names || "")
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean)
      .map((g) => `local/${g}`);
    return { type, username, groups, blocked: !!rows[0].blocked, known: true };
  }
  const rows = await mysql.do("SELECT `groups`, blocked FROM AnsibleForms.`directory_users` WHERE type = ? AND username = ?", [type, username]);
  if (!rows?.length) return { type, username, groups: [], blocked: false, known: false };
  return { type, username, groups: keptGroups(rows[0].groups), blocked: !!rows[0].blocked, known: true };
}

/**
 * The roles of the configuration, read once per call : what a user's roles and options come from.
 *
 * Returns:
 *   Promise<object[]>: the roles ; none when the configuration cannot be read.
 */
export async function configRoles() {
  try {
    const config = await Form.load(null, null, null, true);
    return Array.isArray(config?.roles) ? config.roles : [];
  } catch (err) {
    logger.warning(`The roles could not be read for the approval delegations: ${err?.message || err}`);
    return [];
  }
}

/**
 * A user with their roles and options as a sign-in would give them today, from their groups as
 * the app knows them.
 *
 * Args:
 *   ref (string): the user, type/username.
 *   roles (object[]): the configuration's roles (configRoles).
 *
 * Returns:
 *   Promise<object>: { type, username, groups, roles, options, blocked, known }.
 */
export async function asUser(ref, roles) {
  const p = await principalOf(ref);
  const ro = User.rolesAndOptionsFrom(roles, p.groups, `${p.type}/${p.username}`);
  return { ...p, roles: ro.roles, options: ro.options };
}

/**
 * Whether a user's roles let their approvals be delegated (allowApprovalDelegation, on unless a
 * role turns it off).
 *
 * Args:
 *   user (object): the user with their options (asUser, or the signed-in user).
 *
 * Returns:
 *   boolean: true when they may delegate.
 */
export const mayDelegate = (user) => user?.options?.[DELEGATION_OPTION] !== false;

// ===========================================================================
// THE MODEL
// ===========================================================================

const ApprovalDelegation = {};

/**
 * Every delegation, its name (nameOf) beside it, by user and first day.
 *
 * Returns:
 *   Promise<object[]>: the rows.
 */
ApprovalDelegation.findAll = async function () {
  const rows = (await mysql.do(`SELECT ${COLUMNS} FROM ${TABLE} ORDER BY \`user\`, \`start\``)) || [];
  return rows.map((r) => ({ ...r, name: nameOf(r) }));
};

/**
 * One delegation.
 *
 * Args:
 *   id (number|string): its id.
 *
 * Returns:
 *   Promise<object|null>: the row, null when there is none.
 */
ApprovalDelegation.findById = async function (id) {
  const row = (await mysql.do(`SELECT ${COLUMNS} FROM ${TABLE} WHERE id = ?`, [id]))?.[0];
  return row ? { ...row, name: nameOf(row) } : null;
};

/**
 * A user's own delegations and those to them that have not ended.
 *
 * Args:
 *   user (object): the signed-in user, { type, username }.
 *   now (Date): the moment.
 *
 * Returns:
 *   Promise<{ mine: object[], toMe: object[], today: string }>
 */
ApprovalDelegation.findFor = async function (user, now = new Date()) {
  const me = refOf(user);
  const day = await today(now);
  const rows = (await mysql.do(`SELECT ${COLUMNS} FROM ${TABLE} WHERE (\`user\` = ? OR delegate_to = ?) AND \`end\` >= ? ORDER BY \`start\``, [me, me, day])) || [];
  return {
    mine: rows.filter((r) => r.user === me).map((r) => ({ ...r, name: nameOf(r) })),
    toMe: rows.filter((r) => r.delegate_to === me).map((r) => ({ ...r, name: nameOf(r) })),
    today: day,
  };
};

/**
 * Checks a delegation before it is kept : its fields, its periods against the user's others, and
 * the user's roles.
 *
 * Args:
 *   d (object): the delegation (canonical).
 *   id (number|null): the delegation it replaces, when one is changed.
 *   opts (object): { fromRepo, fromSeed } - a repository's or the seed's, whose entries the app
 *     does not refuse for the user's roles (they are said inactive instead).
 *
 * Raises:
 *   Errors.BadRequestError: what is wrong, joined.
 */
ApprovalDelegation.check = async function (d, id = null, opts = {}) {
  const problems = problemsOf(d);
  if (!problems.length) {
    const others = (await mysql.do(`SELECT ${COLUMNS} FROM ${TABLE} WHERE \`user\` = ? AND id <> ?`, [d.user, id ?? 0])) || [];
    const clash = others.find((o) => overlaps(o, d));
    if (clash) problems.push(`start, end: ${d.user} already delegates from ${clash.start} to ${clash.end}`);
    if (!opts.fromRepo && !opts.fromSeed) {
      const user = await asUser(d.user, await configRoles());
      if (!mayDelegate(user)) problems.push(`user: the roles of ${d.user} do not allow delegating approvals`);
    }
  }
  if (problems.length) throw new Errors.BadRequestError(problems.join("; "));
};

/**
 * Keeps a new delegation.
 *
 * Args:
 *   data (object): { user, delegate_to, start, end, comment }.
 *   opts (object): { by (who made it, type/username), fromRepo }.
 *
 * Returns:
 *   Promise<number>: its id.
 */
ApprovalDelegation.create = async function (data, opts = {}) {
  const d = canonical({ comment: "", ...data });
  await ApprovalDelegation.check(d, null, opts);
  const res = await mysql.do(`INSERT INTO ${TABLE} (\`user\`, delegate_to, \`start\`, \`end\`, comment, created_by) VALUES (?,?,?,?,?,?)`, [
    d.user,
    d.delegate_to,
    d.start,
    d.end,
    d.comment || null,
    opts.by || null,
  ]);
  return res.insertId;
};

/**
 * Changes a delegation : the fields given, the others kept.
 *
 * Args:
 *   data (object): what changes.
 *   id (number|string): the delegation.
 *   opts (object): { fromRepo, fromSeed }.
 *
 * Returns:
 *   Promise<void>
 *
 * Raises:
 *   Errors.NotFoundError: no such delegation.
 */
ApprovalDelegation.update = async function (data, id, opts = {}) {
  const row = await ApprovalDelegation.findById(id);
  if (!row) throw new Errors.NotFoundError(`Approval delegation ${id} not found`);
  const d = canonical({ ...row, ...data });
  await ApprovalDelegation.check(d, Number(id), opts);
  await mysql.do(`UPDATE ${TABLE} SET \`user\` = ?, delegate_to = ?, \`start\` = ?, \`end\` = ?, comment = ? WHERE id = ?`, [d.user, d.delegate_to, d.start, d.end, d.comment || null, id]);
};

/**
 * Removes a delegation.
 *
 * Args:
 *   id (number|string): the delegation.
 *
 * Returns:
 *   Promise<void>
 */
ApprovalDelegation.delete = async function (id) {
  await mysql.do(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
};

/**
 * The users a user stands in for today : the active delegations to them, whose user is not
 * blocked, whose roles allow delegating, and when the delegate is not blocked either. Each with
 * their roles and groups as the app knows them today (asUser), for the approval checks
 * (lib/approvalStages.js). A delegate's own delegations are never handed on.
 *
 * Args:
 *   user (object): the signed-in user, { type, username }.
 *   now (Date): the moment.
 *
 * Returns:
 *   Promise<object[]>: the users, { type, username, roles, groups, options } ; none on an error
 *     (logged), so a page never fails for it.
 */
ApprovalDelegation.delegatorsOf = async function (user, now = new Date()) {
  if (!user?.username) return [];
  try {
    const me = refOf(user);
    const day = await today(now);
    const rows = (await mysql.do(`SELECT \`user\` FROM ${TABLE} WHERE delegate_to = ? AND \`start\` <= ? AND \`end\` >= ?`, [me, day, day])) || [];
    if (!rows.length) return [];
    const self = await principalOf(me);
    if (self.blocked) return [];
    const roles = await configRoles();
    const out = [];
    for (const r of rows) {
      const u = await asUser(r.user, roles);
      if (u.blocked || !mayDelegate(u)) continue;
      out.push(u);
    }
    return out;
  } catch (err) {
    logger.error(`The approval delegations of ${user.type}/${user.username} could not be read: ${err?.message || err}`);
    return [];
  }
};

export default ApprovalDelegation;
