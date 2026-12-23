/******************************************************************/
/*                                                                */
/*  The left menus' memory : what each menu showed last, so it    */
/*  draws at once when its page opens, then takes the fresh data  */
/*  - it does not empty and refill (a blink) every time its       */
/*  section is entered, nor on a reload. Forgotten at logout : it */
/*  is the user's data.                                           */
/*                                                                */
/*  The one helper of every left menu whose entries or counts     */
/*  come from the server (MENUS below : the forms' categories,    */
/*  the jobs' counts, the future jobs' counts, the designer's     */
/*  sections' counts) ; the settings and profile menus are drawn  */
/*  from the user alone and need none.                            */
/*                                                                */
/*  Kept in two places : in the page's memory (every page of the  */
/*  tab shares it), and a copy of what the menu draws in the      */
/*  tab's sessionStorage, for its user only, so a reload draws    */
/*  the menu at once from it. A menu drawn from that copy is read */
/*  again (fromReload) and what changed then changes in place.    */
/*                                                                */
/******************************************************************/
import { effectScope, shallowRef, watch } from 'vue';
import TokenStorage from '@/lib/TokenStorage';

const memory = new Map();
// the menus drawn from the tab's copy, not refreshed since the reload
const fromTab = new Set();

// the sessionStorage keys' prefix
const STORED = 'af_menu_';

/**
 * What the forms menu draws of the forms list (AppFormsMenu, AppMenuItem) : the categories, and
 * each form's name and categories (the counts), nothing of the forms' fields.
 *
 * Args:
 *   config (Object|null): the forms list (Form.list).
 *
 * Returns:
 *   Object|null: { categories, forms: [{ name, categories }] } ; null without forms.
 */
export function packForms(config) {
  if (!Array.isArray(config?.forms)) return null;
  return {
    categories: config.categories || [],
    forms: config.forms.map((f) => ({ name: f.name, categories: f.categories })),
  };
}

/**
 * What the jobs menu counts of the jobs (AppJobsSidebar) : each top job's status, nothing else.
 *
 * Args:
 *   jobs (Array|null): the jobs.
 *
 * Returns:
 *   Array|null: [{ status }] ; null without jobs.
 */
export function packJobs(jobs) {
  if (!Array.isArray(jobs)) return null;
  return jobs.filter((j) => !j?.parent_id).map((j) => ({ status: j.status }));
}

/**
 * A menu's counts, by entry, once every one is known (an unknown one is undefined, which the
 * tab's copy could not tell from absent).
 *
 * Args:
 *   counts (Object|null): the counts by entry.
 *
 * Returns:
 *   Object|null: a copy ; null while one is unknown.
 */
export function packCounts(counts) {
  if (!counts || typeof counts !== 'object') return null;
  return Object.values(counts).some((v) => v === undefined) ? null : { ...counts };
}

// ------------------------------------------------------------------
// every left menu remembered, by name, with what of it is kept across a reload
// ------------------------------------------------------------------
export const MENUS = {
  // the forms menu's categories and counts (AppFormsMenu)
  forms: packForms,
  // the jobs menu's counts by status (AppJobsSidebar, lib/jobsMenuCounts.js)
  jobs: packJobs,
  // the jobs menu's future counts : schedules, stored jobs, system tasks
  jobsFuture: packCounts,
  // the designer menu's counts by section (composables/useSectionCounts.js)
  designerCounts: packCounts,
  // not a menu : what chooses a record's buttons on its page's title line, by list (managed, a
  // database credential, the default LDAP directory - lib/recordButtons.js), so a reloaded record
  // page draws them grey as they will be
  recordFacts: (facts) => (facts && typeof facts === 'object' ? { ...facts } : null),
  // not a menu : the shapes of the pages last left, by address (lib/pageShape.js), the newest 30
  pageShapes: (shapes) =>
    shapes && typeof shapes === 'object' ? Object.fromEntries(Object.entries(shapes).slice(-30)) : null,
  // not a menu : the checks the Summary said last (pages/admin/summary.vue), there at once while they
  // are read again
  healthChecks: (checks) => (Array.isArray(checks) ? checks : null),
  // not a menu : the page size each named pager last fitted to the screen (components/BsPagination),
  // so a list read page by page (the audit log) asks the server for that many at once
  pageSizes: (sizes) =>
    sizes && typeof sizes === 'object'
      ? Object.fromEntries(Object.entries(sizes).filter(([, v]) => Number.isInteger(v)))
      : null,
};

/**
 * The user signed in : the stored copy is theirs only.
 *
 * Returns:
 *   string: the username ; empty when nobody is signed in.
 */
function currentUser() {
  try {
    return TokenStorage.getPayload()?.user?.username || '';
  } catch {
    return '';
  }
}

/**
 * The copy of a menu kept in the tab, when it is the signed-in user's.
 *
 * Args:
 *   key (string): the menu's name.
 *
 * Returns:
 *   *: the kept value ; null when there is none, it is another user's or it cannot be read.
 */
function readStored(key) {
  try {
    const kept = JSON.parse(sessionStorage.getItem(STORED + key) || 'null');
    const user = currentUser();
    return kept && user && kept.user === user ? kept.value : null;
  } catch {
    return null;
  }
}

/**
 * Keeps a menu's copy in the tab, for the signed-in user (nothing kept without one).
 *
 * Args:
 *   key (string): the menu's name.
 *   value (*): what to keep ; null removes the copy.
 */
function writeStored(key, value) {
  try {
    const user = currentUser();
    if (value == null || !user) sessionStorage.removeItem(STORED + key);
    else sessionStorage.setItem(STORED + key, JSON.stringify({ user, value }));
  } catch {
    // a full or blocked storage : the menu is only not kept across a reload
  }
}

/**
 * The remembered value of a menu, shared by every page that shows it.
 *
 * Args:
 *   key (string): the menu's name.
 *   initial (*): the value before anything was remembered.
 *
 * Returns:
 *   Ref: the value ; set it to remember the new one.
 */
export function remembered(key, initial = null) {
  if (!memory.has(key)) {
    const pack = MENUS[key];
    const kept = pack ? readStored(key) : null;
    if (kept != null) fromTab.add(key);
    const value = shallowRef(kept ?? initial);
    // a menu kept across a reload : each new value kept in the tab too, and fresh from then on.
    // In a scope of its own (detached) : created while a page part is set up, the watch would be
    // that part's, and stop when it goes (the start-up screen) - nothing kept from then on
    if (pack)
      effectScope(true).run(() =>
        // at once (sync) : a value set as the page unloads (lib/pageShape.js) is kept before it goes
        watch(
          value,
          (v) => {
            fromTab.delete(key);
            writeStored(key, pack(v));
          },
          { flush: 'sync' },
        ),
      );
    memory.set(key, value);
  }
  return memory.get(key);
}

/**
 * Whether a menu still shows the tab's copy from before a reload : drawn, but to be read again.
 *
 * Args:
 *   key (string): the menu's name.
 *
 * Returns:
 *   boolean: true until a fresh value replaces the copy.
 */
export function fromReload(key) {
  return fromTab.has(key);
}

/** Forgets every menu's data (a logout : the next user's menus start empty). */
export function forgetMenus() {
  memory.clear();
  fromTab.clear();
  for (const key of Object.keys(MENUS)) writeStored(key, null);
}
