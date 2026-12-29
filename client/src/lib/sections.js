// The sections of the header (AppNav) a page belongs to, by its address : every page's
// title starts with its section, as the header names it (AppSettings) - Jobs › Running,
// Settings › Users › admin, Observability › Overview › Summary, Forms › All forms, Profile › Preferences (the user menu's). A page
// outside them (login, an error) has none.

import { SETTINGS_HOME, OBSERVABILITY_HOME, isObservability } from '@/lib/settingsMenu';
import { observabilitySwitchedOff } from '@/stores/app';

/**
 * The observability's name and icon : Logs when it is switched off (SHOW_OBSERVABILITY), all that is
 * left of it.
 *
 * Args:
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Object: { title, icon }.
 */
export function observabilityName(t) {
  return observabilitySwitchedOff()
    ? { title: t('sidebar.sections.logs'), icon: 'file-lines' }
    : { title: t('nav.observability'), icon: 'chart-line' };
}

/**
 * The section a page belongs to.
 *
 * Args:
 *   path (String): the page's route path.
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Object|null: { title, icon, to } as a crumb, or null for a page outside the sections.
 */
export function sectionOf(path, t) {
  if (path === '/jobs' || path.startsWith('/jobs/')) return { title: t('nav.jobs'), icon: 'history', to: '/jobs/all' };
  if (isObservability(path))
    return { ...observabilityName(t), to: observabilitySwitchedOff() ? path : OBSERVABILITY_HOME };
  if (path === '/settings' || path.startsWith('/settings/')) {
    return { title: t('nav.settings'), icon: 'gear', to: SETTINGS_HOME };
  }
  if (path === '/designer' || path.startsWith('/designer/')) {
    return { title: t('nav.designer'), icon: 'pen-to-square', to: '/designer' };
  }
  if (path === '/profile' || path.startsWith('/profile/'))
    return { title: t('nav.profile'), icon: 'user-gear', to: '/profile' };
  if (path === '/forms' || path.startsWith('/forms/'))
    return { title: t('nav.forms'), icon: 'rectangle-list', to: '/forms/all' };
  return null;
}
