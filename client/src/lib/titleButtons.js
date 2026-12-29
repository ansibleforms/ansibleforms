/******************************************************************/
/*                                                                */
/*  The buttons of a page's title line, as their grey             */
/*  placeholders draw them (AppSkeleton 'buttons') : each by its  */
/*  icon and label, so the grey box is as wide as the real button */
/*  in any font and language. A placeholder is named :            */
/*    'search'          the search box                            */
/*    'save', 'delete'  a button of BUTTONS, by its name          */
/*    'selectAll:users' Select all, with the count the list had   */
/*    'period:jobs'     the period, with the days those are kept  */
/*    { add: {...} }    a list's Add button (lib/addLabel.js)     */
/*    { icon, label }   a button itself (caret : a menu's, split  */
/*                      : with its own caret, switch : a switch)  */
/*    a number          a control's width in pixels (a select)    */
/*                                                                */
/******************************************************************/
import { addButtonLabel } from '@/lib/addLabel';
import { DEFAULT_PERIOD, PERIODS, keptDaysOf, periodLabel } from '@/lib/period';
import { listTotal } from '@/lib/listSkeleton';

// ------------------------------------------------------------------
// the buttons by their names : each its icon and its label's key, as its page draws it
// ------------------------------------------------------------------
export const BUTTONS = {
  save: { icon: 'save', label: 'settings.common.save' },
  delete: { icon: 'trash', label: 'common.delete' },
  testConnection: { icon: 'plug', label: 'settings.common.testConnection' },
  changePassword: { icon: 'lock', label: 'settings.common.changePassword' },
  sendTest: { icon: 'paper-plane', label: 'settings.notificationChannels.sendTest' },
  pull: { icon: 'download', label: 'settings.repositories.pull' },
  push: { icon: 'upload', label: 'settings.repositories.push' },
  reset: { icon: 'redo', label: 'settings.repositories.reset' },
  runNow: { icon: 'play', label: 'settings.schedules.runSchedule' },
  openInForm: { icon: 'play', label: 'settings.storedJobs.openInForm' },
  pullAll: { icon: 'download', label: 'settings.repositories.pullAll' },
  pushAll: { icon: 'upload', label: 'settings.repositories.pushAll' },
  importBackup: { icon: 'file-import', label: 'settings.backups.import' },
  createBackup: { icon: 'file-export', label: 'settings.backups.create' },
  downloadBackup: { icon: 'download', label: 'settings.backups.download' },
  restoreBackup: { icon: 'undo', label: 'settings.backups.restore' },
  endSessions: { icon: 'right-from-bracket', label: 'settings.directory.endSessions' },
  forget: { icon: 'eraser', label: 'settings.directory.forget' },
  refreshJobs: { icon: 'arrows-rotate', label: 'jobs.refresh' },
  refreshAudit: { icon: 'arrows-rotate', label: 'audit.refresh' },
  refreshStatus: { icon: 'arrows-rotate', label: 'health.refresh' },
  resetAudit: { icon: 'filter-circle-xmark', label: 'audit.reset' },
  download: { icon: 'download', label: 'logs.download' },
  columns: { icon: 'table-columns', label: 'dataTable.columns', caret: true },
  export: { icon: 'file-csv', label: 'dataTable.export' },
  favourites: { icon: 'star', label: 'forms.favourites' },
  favourite: { icon: 'star', label: 'forms.favourite' },
  history: { icon: 'clock-rotate-left', label: 'formHistory.title' },
  showExtravars: { icon: 'eye', label: 'form.extraVars' },
  reloadForm: { icon: 'redo', label: 'form.reloadForm' },
  loadFromStore: { icon: 'file-import', label: 'form.loadFromStore' },
  newToken: { icon: 'plus', label: 'profilePage.token.new' },
  newDelegation: { icon: 'plus', label: 'delegations.new' },
  addRole: { icon: 'plus', label: 'settings.settingsPage.addRole' },
  changeOwnPassword: { icon: 'key', label: 'profilePage.change' },
  startDesigner: { icon: 'unlock', label: 'designer.startDesigner', switch: true },
  lockedByMe: { icon: 'lock', label: 'designer.lockedByMe', switch: true },
};

/**
 * A placeholder as AppSkeleton draws it : the search box, a width in pixels, or a button by its icon
 * and label.
 *
 * Args:
 *   item (string|number|object): the placeholder, as named above.
 *   i18n (object): { t, te, locale } - vue-i18n's functions and the user's language (a string).
 *
 * Returns:
 *   string|object: 'search', a width ('132px'), or { icon, label, caret, split, switch } ; the
 *     period, { select, period }.
 */
export function resolveButton(item, i18n) {
  const { t } = i18n;
  if (item === 'search') return 'search';
  if (typeof item === 'number') return `${item}px`;
  // an Observability page's period (AppPeriodSelect), as wide as its longest choice
  if (typeof item === 'string' && item.startsWith('period:')) {
    const locale = typeof i18n.locale === 'string' ? i18n.locale : i18n.locale?.value;
    const choice = (key) => periodLabel(key, keptDaysOf(item.split(':')[1]), { t, locale });
    return { select: { options: PERIODS.map(choice), value: choice(DEFAULT_PERIOD) }, period: true };
  }
  if (typeof item === 'string' && item.startsWith('selectAll')) {
    // its count : the list's rows the last time (a digit the first time)
    const total = listTotal(item.split(':')[1]);
    // none could be ticked the last time : the table shows no Select all
    if (total === 0) return null;
    return { icon: 'check-double', label: t('dataTable.selectAll', { count: total ?? 0 }) };
  }
  if (typeof item === 'string') {
    const b = BUTTONS[item];
    return b ? { ...b, label: t(b.label) } : '100px';
  }
  if (item?.add)
    return { icon: item.add.icon || 'plus', label: addButtonLabel(i18n, { ...item.add, label: t(item.add.label) }) };
  if (item?.view) return { icon: item.view === 'list' ? 'th-list' : 'th', label: t(`forms.${item.view}`), split: true };
  return item;
}

/**
 * A table's own controls on the title line (BsDataTable, BsColumnPicker) : its search, Select all
 * when its rows can be ticked, the columns' menu, the export.
 *
 * Args:
 *   kind (string|null): the list's word, for Select all's count (lib/listSkeleton.js).
 *   options (object): { selectable, exported } - which of them the table has (both by default).
 *
 * Returns:
 *   Array: 'search', then the buttons by their names.
 */
export function tableButtons(kind, { selectable = true, exported = true } = {}) {
  return ['search', ...(selectable ? [`selectAll:${kind || ''}`] : []), 'columns', ...(exported ? ['export'] : [])];
}

/**
 * The title line of a profile view (pages/profile.vue) : the search of the views that have one,
 * Save, Change password (a local user's), the tokens' table and New token.
 *
 * Args:
 *   view (string): the view's name (account, preferences, password, permissions, approvals,
 *     token).
 *   local (boolean): the user signs in with a password of the app's own.
 *   tab (string): the view's tab the address names (approvals : to-me has no New delegation).
 *
 * Returns:
 *   Array|null: the controls ; null for a view without any.
 */
export function profileButtons(view, local, tab = '') {
  // its tables' search, columns and export, as a list's (read only : no Select all)
  if (view === 'account') return tableButtons('account', { selectable: false });
  if (view === 'preferences' || view === 'notifications') return ['search', 'save'];
  if (view === 'password') return local ? ['changeOwnPassword'] : null;
  // its tables' columns and export before the page's search (AppLinkedTable's, AppSettings)
  if (view === 'permissions') return ['columns', 'export', 'search'];
  if (view === 'token') return [...tableButtons('tokens'), 'newToken'];
  // the approval delegations : the open tab's table, and New delegation on the user's own (left out
  // for who may not delegate, once known)
  if (view === 'approvals')
    return [...tableButtons('delegations', { selectable: false }), ...(tab === 'to-me' ? [] : ['newDelegation'])];
  return null;
}

export default { BUTTONS, resolveButton, tableButtons, profileButtons };
