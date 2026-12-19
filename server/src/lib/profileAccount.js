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

// what a user's record never carries out of the server
const SECRET_FIELDS = ['password'];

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
    user: user ? (await withUserJobCounts([user]))[0] : null,
    groups: await groupRows(me, data),
    roles: roleRows(me, data),
  };
}

export default { accountOf };
