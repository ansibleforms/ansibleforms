/******************************************************************/
/*                                                                */
/*  useSectionCounts : how many elements each Designer section    */
/*  holds, for the count beside its entry in the left menu, shown */
/*  once the designer is started (the lock is the user's). The    */
/*  forms, categories and constants come from the configuration   */
/*  the designer has read ; the others from the lists their own   */
/*  sections read (the files' list, the workflows' names, the     */
/*  execution environments). All are read once the page opens, the  */
/*  designer off too, so they show together, at once, when it is  */
/*  started ; the lists again whenever a section opens.           */
/*                                                                */
/*  The counts shown last are kept with the menus' memory         */
/*  (lib/menuMemory.js) : the menu draws them at once when the    */
/*  page opens again, or after a reload, until the lists answer.  */
/*                                                                */
/******************************************************************/
import { ref, computed, watch } from 'vue';
import axios from 'axios';
import { remembered } from '@/lib/menuMemory';

// the sections whose count comes from a list of their own, and how it is counted
const LISTS = {
  // the configuration, before the designer has read it itself : its forms, categories, constants
  Config: {
    // the index (each form summarized) : enough to count, never every form whole
    url: '/api/v2/config?index=1',
    count: (d) => ({
      Forms: Array.isArray(d?.forms) ? d.forms.length : 0,
      Categories: categoriesCount(d?.categories),
      Constants: Object.keys(d?.constants || {}).length,
    }),
  },
  Playbooks: { url: '/api/v2/files/playbooks', count: (d) => filesOf(d).length },
  VarsFiles: { url: '/api/v2/files/vars', count: (d) => filesOf(d).length },
  // an inventory is a folder of its own : the first part of its files' paths, once each
  Inventories: { url: '/api/v2/files/inventories', count: (d) => inventoriesOf(filesOf(d)) },
  // the workflows themselves, not their files : a file may hold several
  Workflows: { url: '/api/v2/files/workflows/names', count: (d) => recordsOf(d).length },
  RteImages: { url: '/api/v2/ee-images/', count: (d) => recordsOf(d).length },
  CredentialTypes: { url: '/api/v2/credential-types/', count: (d) => recordsOf(d).length },
};

// ─── a section's list changed : its count read again at once ──────────────────
// The last change a section said, { section, at } : the designer watches it and reads that
// section's count again, so a file made, imported or removed counts at once
export const sectionChange = ref(null);
// a files section's kind (AppProjectFiles) : its section's name
const SECTION_OF_KIND = {
  playbooks: 'Playbooks',
  vars: 'VarsFiles',
  inventories: 'Inventories',
  workflows: 'Workflows',
};

/**
 * Says a section's list changed (a file or an element made, imported, saved or removed).
 *
 * Args:
 *   section (string): the section's name (RteImages), or a files section's kind (playbooks).
 */
export function noteSectionChange(section) {
  sectionChange.value = { section: SECTION_OF_KIND[section] || section, at: Date.now() };
}

/**
 * The files of a files section's list answer.
 *
 * Args:
 *   d (object): the answer's data.
 *
 * Returns:
 *   object[]: its files, [] when it has none.
 */
const filesOf = (d) => (Array.isArray(d?.files) ? d.files : []);

/**
 * The records of a list answer ({ count, records }).
 *
 * Args:
 *   d (object): the answer's data.
 *
 * Returns:
 *   object[]: its records, [] when it has none.
 */
const recordsOf = (d) => (Array.isArray(d?.records) ? d.records : []);

/**
 * How many inventories a list of inventory files holds : each inventory is a folder, the first
 * part of its files' paths.
 *
 * Args:
 *   files (object[]): the files, { path }.
 *
 * Returns:
 *   number: the inventories.
 */
export function inventoriesOf(files) {
  const names = new Set();
  for (const f of files) {
    const path = String(f?.path || '');
    if (path.includes('/')) names.add(path.split('/')[0]);
  }
  return names.size;
}

/**
 * How many categories a list of categories holds, its sub categories included.
 *
 * Args:
 *   list (object[]): the categories, each with its sub categories in items.
 *
 * Returns:
 *   number: the categories.
 */
export function categoriesCount(list) {
  if (!Array.isArray(list)) return 0;
  return list.reduce((n, c) => n + 1 + categoriesCount(c?.items), 0);
}

/**
 * The counts of the Designer's sections.
 *
 * Args:
 *   options (object):
 * *     loaded (Ref<boolean>): the configuration is read.
 *     forms (Ref<object>): the forms, by id.
 *     categories (Ref<object[]>): the categories, parsed.
 *     constants (Ref<object>): the constants, parsed.
 *
 * Returns:
 *   object: countOf(section) (a number, or null while unknown), ready (Ref : every list answered
     once, or the counts shown last are known), refresh() (reads the lists again).
 */
export function useSectionCounts({ loaded, forms, categories, constants }) {
  // the lists' counts, by section ; a section absent is not read yet
  const listed = ref({});
  // every list answered once (read or not readable) : the counts show together, never in turns
  const answered = ref(false);
  // the counts shown last (lib/menuMemory.js) : shown until the lists answer
  const last = remembered('designerCounts', null);
  // counts to show : the lists' own, or those shown last
  const ready = computed(() => answered.value || last.value != null);

  /**
   * Reads the lists again, or one section's (only) : the configuration's only until the designer
   * has read it itself. A
   * count kept while it is read again, so nothing blinks ; a list that cannot be read leaves its
   * count unknown.
   */
  async function refresh(only = null) {
    const sections = Object.entries(LISTS).filter(
      ([section]) => !(section === 'Config' && loaded.value) && (!only || section === only),
    );
    await Promise.all(
      sections.map(async ([section, list]) => {
        try {
          const res = await axios.get(list.url);
          const counted = list.count(res.data?.data ?? res.data);
          listed.value = { ...listed.value, ...(section === 'Config' ? counted : { [section]: counted }) };
        } catch {
          // not readable (no right to it, the server down) : no count rather than a false 0
          const rest = { ...listed.value };
          delete rest[section];
          listed.value = rest;
        }
      }),
    );
    answered.value = true;
  }

  // the configuration's own : known once it is read
  const fromConfig = computed(() =>
    loaded.value
      ? {
          Forms: Object.keys(forms.value || {}).length,
          Categories: categoriesCount(categories.value),
          Constants: Object.keys(constants.value || {}).length,
        }
      : {},
  );

  /**
   * A section's count.
   *
   * Args:
   *   section (string): the section's name (Forms, Playbooks, ...).
   *
   * Returns:
   *   number|null: its count, null while unknown.
   */
  function countOf(section) {
    if (!answered.value) return last.value?.[section] ?? null;
    if (section in fromConfig.value) return fromConfig.value[section];
    return section in listed.value ? listed.value[section] : null;
  }

  // the counts shown, kept for the next time the menu draws (every count known at once)
  watch(
    () => (answered.value ? { ...listed.value, ...fromConfig.value } : null),
    (counts) => {
      if (counts) last.value = counts;
    },
  );

  return { countOf, ready, refresh };
}
