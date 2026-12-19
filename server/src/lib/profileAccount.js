// Profile > Account : the signed-in user's own rows, as the Users, Groups and Roles lists of
// Settings > Access show them (the same fields, the same counts), for a user who may not read those
// lists. Only the user's own record, its own groups and its own roles : never another user's.
import User from '../models/user.model.js';
import Group from '../models/group.model.js';
import DirectoryUser from '../models/directoryUser.model.js';
import { configRoles, withUserRoleCounts, withGroupRoleCounts } from './roleCounts.js';
import { withUserJobCounts } from './jobCounts.js';
import { directoryUserRows, directoryGroupRows } from './directoryViews.js';
import { memberRefs } from './directoryTypes.js';
import { isEveryoneRole } from './defaultRole.js';
import Errors from './errors.js';
import RepoObjects from './repoObjects/index.js';
import { userBefore, userSaved } from './repoObjects/access.js';

// what a user's record never carries out of the server
const SECRET_FIELDS = ['password'];
/**
 * Whether a text is an email as the users' pages check it (client pages/admin/user.vue) :
 * something@something.tld, no spaces, one @, a dot inside the part after it. Checked by hand,
 * in one pass, rather than by a regular expression, whose backtracking could take polynomial
 * time on a crafted value (CodeQL js/polynomial-redos).
 *
 * Args:
 *   text (string): the value.
 *
 * Returns:
 *   boolean: true for an email.
 */
export function isEmail(text) {
  if (typeof text !== 'string' || /\s/.test(text)) return false;
  const at = text.indexOf('@');
  if (at < 1 || at !== text.lastIndexOf('@')) return false;
  // a dot with something before and after it, as the users' pages ask
  return text.slice(at + 2, -1).includes('.');
}
// the longest description and email the users' tables keep (users and directory_users)
const MAX_DESCRIPTION = 250;
const MAX_EMAIL = 250;

/**
 * Whether the session's user is a local account (no type, or local).
 *
 * Args:
 *   me (object): the session's user.
 *
 * Returns:
 *   boolean: true for an account of the app's own.
 */
function isLocal(me) {
  return !me?.type || me.type === 'local';
}

/**
 * What the user may change of its own row on its account page : its description always, its
 * email only for a local account. An LDAP, Entra ID or OpenID Connect user's email is written
 * again from its directory at every sign-in (DirectoryUser.recordSignIn), so a change would not
 * last.
 *
 * Args:
 *   me (object): the session's user.
 *
 * Returns:
 *   object: { description, email } - each true when the user may change it.
 */
export function editableOf(me) {
  return { description: true, email: isLocal(me) };
}

/**
 * A user's record without its secrets.
 *
 * Args:
 *   row (object): the record.
 *
 * Returns:
 *   object: the same, its password left out.
 */
function withoutSecrets(row) {
  const out = { ...row };
  for (const k of SECRET_FIELDS) delete out[k];
  return out;
}

/**
 * The user's row of the Users list : a local user's record with its role count, or an LDAP or SSO
 * user's directory row ; one not seen yet in the directory, a row from its session.
 *
 * Args:
 *   me (object): the session's user, { username, type, groups, roles, email }.
 *   data (object): { users, groups, seen, roles } - the local users and groups, the directory
 *     users, the config's roles.
 *
 * Returns:
 *   Promise<object|null>: the row ; null when the local user is no longer there.
 */
async function userRow(me, { users, groups, seen, roles }) {
  if (!me.type || me.type === 'local') {
    const mine = (users || []).find((u) => u.username === me.username);
    if (!mine) return null;
    const [counted] = await withUserRoleCounts([withoutSecrets(mine)], groups);
    return { ...counted, source: 'local' };
  }
  const lower = String(me.username).toLowerCase();
  const found = directoryUserRows(seen, roles).find(
    (r) => r.source === me.type && String(r.username).toLowerCase() === lower,
  );
  return (
    found || {
      id: `${me.type}/${me.username}`,
      source: me.type,
      username: me.username,
      description: '',
      email: me.email || '',
      group_ids: me.groups || [],
      role_count: (me.roles || []).filter((r) => r !== 'public').length,
      seen: true,
      blocked: false,
      last_login: null,
    }
  );
}

/**
 * The user's groups as rows of the Groups list : its local groups (their users and roles
 * counted, as the list counts them) and its LDAP or SSO groups (their directory rows).
 *
 * Args:
 *   me (object): the session's user, its groups prefixed (local/admins, ldap/ops).
 *   data (object): { groups, seen, roles }.
 *
 * Returns:
 *   Promise<object[]>: the rows, { id, source, name, description, user_count, role_count }.
 */
async function groupRows(me, { groups, seen, roles }) {
  const refs = new Set(me.groups || []);
  const local = (groups || []).filter((g) => refs.has(`local/${g.name}`));
  const localRows = (await withGroupRoleCounts(local)).map((g) => ({ ...g, source: 'local' }));
  const directory = directoryGroupRows(seen, roles)
    .filter((g) => refs.has(g.id))
    // who else is in it stays the list's : the count only
    .map(({ members: _members, ...g }) => g);
  return [...localRows, ...directory];
}

/**
 * The user's roles as rows of the Roles list : each its name, its description, how many users it
 * reaches (those it names, and the local users of its local groups, each once) and how many groups
 * it names ; the role everyone has reaches all (null counts).
 *
 * Args:
 *   me (object): the session's user, its role names.
 *   data (object): { users, groups, roles }.
 *
 * Returns:
 *   object[]: the rows, { id, name, description, users, groups, everyone }.
 */
function roleRows(me, { users, groups, roles }) {
  const mine = new Set((me.roles || []).map(String));
  const nameOf = new Map((groups || []).map((g) => [g.id, g.name]));
  return (roles || [])
    .filter((r) => mine.has(r.name))
    .map((r) => {
      const everyone = isEveryoneRole(r.name);
      if (everyone) return { id: r.name, name: r.name, description: r.description || '', users: null, groups: null, everyone };
      const named = new Set(memberRefs(r.users));
      const localGroups = new Set(
        memberRefs(r.groups)
          .filter((g) => g.startsWith('local/'))
          .map((g) => g.slice('local/'.length)),
      );
      for (const u of users || []) {
        if ((u.group_ids || [u.group_id]).some((id) => localGroups.has(nameOf.get(id)))) named.add(`local/${u.username}`);
      }
      return {
        id: r.name,
        name: r.name,
        description: r.description || '',
        users: named.size,
        groups: memberRefs(r.groups).length,
        everyone,
      };
    });
}

/**
 * Profile > Account : the signed-in user's row, its groups and its roles, as the lists of
 * Settings > Access show them.
 *
 * Args:
 *   me (object): the session's user (req.user.user).
 *
 * Returns:
 *   Promise<object>: { user, groups, roles } - the user's row (null when gone), its groups' rows,
 *     its roles' rows.
 */
export async function accountOf(me) {
  const [users, groups, seen, roles] = await Promise.all([
    User.findAll(),
    Group.findAll(),
    DirectoryUser.findAll(),
    configRoles(),
  ]);
  const data = { users, groups, seen, roles };
  const user = await userRow(me, data);
  return {
    // its row, with what its account page shows and may change : its own description (a
    // directory user's note, not the name its directory gave it), its display name, and which
    // fields it may change
    user: user
      ? {
          ...(await withUserJobCounts([user]))[0],
          own_description: isLocal(me) ? user.description || '' : user.note || '',
          display_name: user.display_name || '',
          editable: editableOf(me),
        }
      : null,
    groups: await groupRows(me, data),
    roles: roleRows(me, data),
  };
}

/**
 * Changes the signed-in user's own description and email (PATCH /api/v2/profile/account) : a
 * local account's in its users row, an LDAP or SSO user's description in its directory row (made
 * when it has none yet). An LDAP or SSO user's email is its directory's : a different one is
 * refused. The users repository, when one holds the user, follows the change, as it follows an
 * admin's edit (lib/repoObjects/access.js).
 *
 * Args:
 *   me (object): the session's user (req.user.user) ; never another user.
 *   body (object): { description?, email? } - any other key is ignored.
 *   say (Function): the message of a key of resources (lib/i18n.js, in the request's language).
 *
 * Returns:
 *   Promise<object>: the account as accountOf reads it after the change.
 *
 * Raises:
 *   Errors.BadRequestError: nothing to change, a value not a string or too long, an email that is
 *     no address, or a directory user's email changed.
 *   Errors.NotFoundError: a local user whose row is gone.
 *   Errors.ConflictError: the users repository cannot follow the change now (lib/repoObjects).
 */
export async function updateAccount(me, body, say = (key) => key) {
  const has = (key) => body && Object.prototype.hasOwnProperty.call(body, key);
  if (!has('description') && !has('email')) throw new Errors.BadRequestError(say('accountNothingToChange'));
  // each a string (null : cleared), trimmed, never longer than its column
  const value = (key) => (body[key] === null || body[key] === undefined ? '' : body[key]);
  for (const key of ['description', 'email']) {
    if (!has(key)) continue;
    if (typeof value(key) !== 'string') throw new Errors.BadRequestError(say('accountNothingToChange'));
  }
  const description = has('description') ? value('description').trim() : undefined;
  const email = has('email') ? value('email').trim() : undefined;
  if ((description || '').length > MAX_DESCRIPTION || (email || '').length > MAX_EMAIL) {
    throw new Errors.BadRequestError(say('accountTooLong'));
  }
  if (email && !isEmail(email)) throw new Errors.BadRequestError(say('accountEmailInvalid'));

  if (isLocal(me)) {
    const mine = await User.findByUsername(me.username).catch(() => null);
    if (!mine?.id) throw new Errors.NotFoundError(say('userNotFound'));
    const data = {};
    if (description !== undefined) data.description = description;
    if (email !== undefined) data.email = email;
    // one of the users repository : its changed fields written to its entry, as an admin's edit
    const before = await userBefore({ id: mine.id });
    await RepoObjects.holding([], async () => {
      await User.update(data, mine.id);
      await userSaved(before, await userBefore({ id: mine.id }));
    }, before);
    return accountOf(me);
  }

  // an LDAP or SSO user : its email is the directory's, written again at every sign-in
  const seen = await DirectoryUser.find(me.type, me.username).catch(() => null);
  if (email !== undefined && email !== String(seen?.email ?? me.email ?? '').trim()) {
    throw new Errors.BadRequestError(say('accountEmailFromDirectory'));
  }
  if (description !== undefined) {
    // the users repository, when there is one : the description written to its entry, or a new
    // entry for a user it did not hold yet (as blocking one does, controllers/v2/directory)
    const which = { type: me.type, username: me.username };
    const before = await userBefore(which);
    await RepoObjects.holding(before ? [] : ['users'], async () => {
      await DirectoryUser.setDescription(me.type, me.username, description);
      await userSaved(before, await userBefore(which));
    }, before);
  }
  return accountOf(me);
}

export default { accountOf, updateAccount, editableOf };
