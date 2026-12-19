/******************************************************************/
/*                                                                */
/*  Approval delegations (server/src/models/                      */
/*  approvalDelegation.model.js) as the app shows them : a user   */
/*  away hands their approvals to another, from a first day to a  */
/*  last one. Shared by the profile's Approvals view              */
/*  (AppProfileDelegations.vue) and Settings > Access >           */
/*  Delegations (config/settings.js) : their days, their users,   */
/*  their columns and why one cannot be changed here.             */
/*                                                                */
/******************************************************************/
import dayjs from 'dayjs';
import Time from '@/lib/Time';
import { esc } from '@/lib/tableCells';
import { repositoryBadge } from '@/lib/repositoryUsage';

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
 * The columns of a list of delegations (BsDataTable) : whose (optional), to whom, from, to, why,
 * and where it is kept.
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
            render: (v) => esc(v || '–'),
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
