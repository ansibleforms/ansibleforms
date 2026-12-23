/******************************************************************/
/*                                                                */
/*  Approval delegations (server/src/models/                      */
/*  approvalDelegation.model.js) as the app shows them : a user   */
/*  away hands their approvals to another user, to the members of */
/*  a group or to the holders of a role (delegate_type), from a   */
/*  first day to a last one. Shared by the profile's Approvals    */
/*  view (AppProfileDelegations.vue) and Settings > Access >      */
/*  Delegations (config/settings.js) : their days, their users,   */
/*  what they are delegated to, the names offered, their columns  */
/*  and why one cannot be changed here.                           */
/*                                                                */
/******************************************************************/
import dayjs from 'dayjs';
import axios from 'axios';
import { icon as faIcon } from '@fortawesome/fontawesome-svg-core';
import { faUser, faUsers, faUserShield } from '@fortawesome/free-solid-svg-icons';
import Time from '@/lib/Time';
import { esc } from '@/lib/tableCells';
import { repositoryBadge } from '@/lib/repositoryUsage';
import { hasPermission } from '@/lib/permission';

// ─── what a delegation goes to ───────────────────────────────────────────────

// what a delegation may go to, the server's DELEGATE_TYPES : a user by name, the members of a
// group, the holders of a role
export const DELEGATE_TYPES = Object.freeze(['user', 'group', 'role']);

// each one's field in the dialogs : its icon (Settings > Access's : users a person, groups
// people, roles a shield), its example and the keys of its label and help, for someone else's
// delegation (Settings, help) and for the user's own (the profile, mine)
const DELEGATE_FIELDS = Object.freeze({
  user: {
    icon: 'user',
    svg: faUser,
    placeholder: 'ldap/maria',
    label: 'delegateUser',
    help: 'delegateToHelp',
    mine: 'delegateUserHelpMine',
  },
  group: {
    icon: 'users',
    svg: faUsers,
    placeholder: 'ldap/DBAs',
    label: 'delegateGroup',
    help: 'delegateGroupHelp',
    mine: 'delegateGroupHelpMine',
  },
  role: {
    icon: 'user-shield',
    svg: faUserShield,
    placeholder: 'dba',
    label: 'delegateRole',
    help: 'delegateRoleHelp',
    mine: 'delegateRoleHelpMine',
  },
});

/**
 * What a delegation goes to, as kept : one of DELEGATE_TYPES, a user when none or another.
 *
 * Args:
 *   type (any): the type as stored or chosen.
 *
 * Returns:
 *   string: user, group or role.
 */
export function delegateTypeOf(type) {
  const kind = String(type ?? '').toLowerCase();
  return DELEGATE_TYPES.includes(kind) ? kind : 'user';
}

/**
 * The choices of the Delegate to dropdown : User, Group, Role.
 *
 * Args:
 *   t (function): vue-i18n's t.
 *
 * Returns:
 *   object[]: the choices, { value, label }.
 */
export function delegateTypeChoices(t) {
  return DELEGATE_TYPES.map((value) => ({ value, label: t(`delegations.type.${value}`) }));
}

/**
 * The name field of a delegation as its type has it : its label, icon, example and help.
 *
 * Args:
 *   t (function): vue-i18n's t.
 *   type (string): user, group or role.
 *   opts (object): { mine : the user's own delegation (the profile), its help saying "you" }.
 *
 * Returns:
 *   object: { label, icon, placeholder, help }.
 */
export function delegateField(t, type, { mine = false } = {}) {
  const f = DELEGATE_FIELDS[delegateTypeOf(type)];
  return {
    label: t(`delegations.${f.label}`),
    icon: f.icon,
    placeholder: f.placeholder,
    help: t(`delegations.${mine ? f.mine : f.help}`),
  };
}

/**
 * The name a delegation keeps, as the server does : a user or a group as type/name (a bare name
 * a local one), a role by its name.
 *
 * Args:
 *   type (string): user, group or role.
 *   text (any): the name as typed.
 *
 * Returns:
 *   string: the name kept ; '' for none.
 */
export function delegateRefOf(type, text) {
  return delegateTypeOf(type) === 'role' ? String(text ?? '').trim() : userRefOf(text);
}

/**
 * What a delegation goes to, in a list : its type's icon, titled, then its name.
 *
 * Args:
 *   t (function): vue-i18n's t.
 *   row (object): the delegation ({ delegate_type, delegate_to }).
 *
 * Returns:
 *   string: the cell's HTML.
 */
export function delegateCell(t, row) {
  const type = delegateTypeOf(row?.delegate_type);
  const title = esc(t(`delegations.type.${type}`));
  const svg = faIcon(DELEGATE_FIELDS[type].svg, { classes: ['me-2', 'text-body-secondary'], title }).html.join('');
  return `<span class="af-delegate-type" title="${title}">${svg}</span>${esc(row?.delegate_to || '–')}`;
}

/**
 * The names a delegation to a role picks from : every role of the app, by its name, which any
 * signed-in user may read (GET /api/v2/profile/roles, the names only). Should that fail, the
 * user's own roles, so the dropdown is never empty for nothing.
 *
 * Args:
 *   profile (object): the signed-in user ({ roles }).
 *
 * Returns:
 *   Promise<string[]>: the names, sorted, each once.
 */
export async function delegateRoleNames(profile) {
  let names;
  try {
    const data = (await axios.get('/api/v2/profile/roles')).data;
    names = (Array.isArray(data) ? data : data?.records || []).map((r) => (typeof r === 'string' ? r : r?.name));
  } catch {
    names = profile?.roles || [];
  }
  return [...new Set(names.filter((n) => typeof n === 'string' && n))].sort((a, b) => a.localeCompare(b));
}

/**
 * The choices of a delegation's role dropdown : a first one asking to choose, then every role.
 *
 * Args:
 *   t (function): vue-i18n's t.
 *   names (string[]): the role names (delegateRoleNames).
 *
 * Returns:
 *   object[]: { value, label } each, the first one empty.
 */
export function delegateRoleChoices(t, names) {
  return [{ value: '', label: t('delegations.chooseRole') }, ...(names || []).map((n) => ({ value: n, label: n }))];
}

/**
 * The names offered while typing a delegation's user or group, where the user may list them :
 * their own groups, and with the settings (all, or Access) the app's users or groups. What cannot
 * be read is left out ; anything may still be typed. A role is picked from a dropdown instead
 * (delegateRoleNames) : none are offered for it here.
 *
 * Args:
 *   type (string): user, group or role.
 *   profile (object): the signed-in user ({ groups, roles, options }).
 *
 * Returns:
 *   Promise<string[]>: the names, sorted, each once.
 */
export async function delegateSuggestions(type, profile) {
  const kind = delegateTypeOf(type);
  const settings = hasPermission(profile?.options, ['showSettings', 'showAccessSettings']);
  const read = async (url, pick) => {
    if (!settings) return [];
    try {
      return pick((await axios.get(url)).data);
    } catch {
      return [];
    }
  };
  const records = (data) => (Array.isArray(data) ? data : data?.records || []);
  let names;
  if (kind === 'user') {
    names = await read('/api/v2/user/', (d) => records(d).map((u) => u?.username && `local/${u.username}`));
  } else if (kind === 'group') {
    const local = await read('/api/v2/group/', (d) => records(d).map((g) => g?.name && `local/${g.name}`));
    names = [...(profile?.groups || []), ...local];
  } else {
    names = [];
  }
  return [...new Set(names.filter((n) => typeof n === 'string' && n))].sort((a, b) => a.localeCompare(b));
}

/**
 * A day of a delegation (YYYY-MM-DD) in the date format the user picked.
 *
 * Args:
 *   day (string): the day, YYYY-MM-DD.
 *
 * Returns:
 *   string: the day as the user reads dates ; a dash for none.
 */
export function dayText(day) {
  if (!day) return '–';
  const d = dayjs(String(day).slice(0, 10));
  return d.isValid() ? d.format(Time.datePattern()) : String(day);
}

/**
 * A user as delegations name them : type/username, a bare name being a local user.
 *
 * Args:
 *   text (any): the user as typed (ldap/maria, bob).
 *
 * Returns:
 *   string: the user (ldap/maria, local/bob) ; '' for none.
 */
export function userRefOf(text) {
  const typed = String(text ?? '').trim();
  if (!typed) return '';
  return typed.includes('/') ? typed : `local/${typed}`;
}

/**
 * Why a delegation cannot be changed or removed here : kept in a repository, or by the config
 * seed. The settings change a repository's one (written to its file) ; the profile does not.
 *
 * Args:
 *   row (object): the delegation ({ repository, managed }).
 *
 * Returns:
 *   string|null: 'repository' or 'seed' ; null when it is the app's own.
 */
export function keptElsewhere(row) {
  if (row?.managed) return 'seed';
  if (row?.repository) return 'repository';
  return null;
}

/**
 * Whether a delegation is running today, in the app's time zone (today as the server says it).
 *
 * Args:
 *   row (object): the delegation ({ start, end }).
 *   today (string): today, YYYY-MM-DD.
 *
 * Returns:
 *   boolean: true from its first day to its last, both included.
 */
export const isActive = (row, today) => !!today && row?.start <= today && row?.end >= today;

/**
 * The columns of a list of delegations (BsDataTable) : whose (optional), to whom (its type's icon
 * before it), from, to, why, and where it is kept.
 *
 * Args:
 *   t (function): vue-i18n's t.
 *   opts (object): { user (show whose approvals, Delegated by), delegate (show to whom,
 *     false for the Delegated to me list, which shows whose instead) }.
 *
 * Returns:
 *   object[]: the columns.
 */
export function delegationColumns(t, { user = false, delegate = true } = {}) {
  return [
    ...(user
      ? [
          {
            key: 'user',
            label: t('delegations.delegatedBy'),
            sortable: true,
            filterable: true,
            render: (v) => esc(v || '–'),
          },
        ]
      : []),
    ...(delegate
      ? [
          {
            key: 'delegate_to',
            label: t('delegations.delegatedTo'),
            sortable: true,
            filterable: true,
            // its type's icon before it : a user, a group, a role
            render: (v, row) => delegateCell(t, row),
          },
        ]
      : []),
    { key: 'start', label: t('delegations.start'), sortable: true, render: (v) => esc(dayText(v)) },
    { key: 'end', label: t('delegations.end'), sortable: true, render: (v) => esc(dayText(v)) },
    {
      key: 'comment',
      label: t('delegations.comment'),
      filterable: true,
      render: (v, row) => `${esc(v || '–')} ${repositoryBadge(t, row)}`.trim(),
    },
  ];
}

// ─── the profile's Approvals view, in two tabs ───────────────────────────────

// its tabs, by their word in the address (/profile/approvals, /profile/approvals/to-me) : the
// user's own delegations first, the first tab, at the view's own address
export const DELEGATION_TABS = ['mine', 'to-me'];

/**
 * The tabs of the profile's Approvals view (pages/profile.vue, and its loading placeholder in
 * lib/pageSkeleton.js) : My delegations and Delegated to me, each with how many rows it holds
 * once they are read.
 *
 * Args:
 *   t (function): vue-i18n's t.
 *   counts (object): { mine, toMe }, the rows of each list ; left out while they are not read,
 *     so the tabs show no count yet.
 *
 * Returns:
 *   object[]: the tabs, { key, label, icon, count }.
 */
export function delegationTabs(t, counts = {}) {
  const tab = (key, label, icon, count) => ({ key, label, icon, ...(Number.isInteger(count) ? { count } : {}) });
  return [
    tab('mine', t('delegations.mine'), 'user-clock', counts.mine),
    tab('to-me', t('delegations.toMe'), 'user-check', counts.toMe),
  ];
}
