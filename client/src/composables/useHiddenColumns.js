/******************************************************************/
/*                                                                */
/*  The columns a table hides, picked with its Columns button     */
/*  (BsColumnPicker) and kept in this browser (a cookie per       */
/*  table). Shared by every table with that button : BsDataTable, */
/*  the jobs list, the audit log and the server log.              */
/*                                                                */
/******************************************************************/
import { ref } from 'vue';
import Helpers from '@/lib/Helpers';

/**
 * The hidden columns of a table.
 *
 * Args:
 *   name (string|null): the table's name, its cookie's ; none : not kept.
 *   columns (Function): () => every column, hidden or not ; defaultHidden : hidden until picked,
 *     mobileHidden : hidden at first on a phone.
 *
 * Returns:
 *   object: { hiddenColumns (a ref of a Set of keys), toggleColumn(key), applyPreset(Set) }.
 */
export function useHiddenColumns(name, columns) {
  /**
   * The columns hidden at the start : those kept, else the columns' own defaults.
   *
   * Returns:
   *   Set: their keys.
   */
  function atStart() {
    const saved = name && Helpers.getCookie(`dt_cols_${name}`);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        const hidden = new Set(Array.isArray(parsed) ? parsed : parsed.hidden || []);
        // a current column that is not in `known` did not exist when this was saved :
        // it gets its own default rather than "visible because it is not in the list"
        if (!Array.isArray(parsed) && Array.isArray(parsed.known)) {
          const known = new Set(parsed.known);
          columns()
            .filter((c) => c.defaultHidden && !known.has(c.key))
            .forEach((c) => hidden.add(c.key));
        }
        return hidden;
      } catch {
        // not one of ours : the defaults
      }
    }
    // First visit : the `defaultHidden` columns, and on a narrow window the `mobileHidden` ones too ;
    // the picker still offers them
    const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 767.98px)').matches;
    return new Set(
      columns()
        .filter((c) => c.defaultHidden || (narrow && c.mobileHidden))
        .map((c) => c.key),
    );
  }
  const hiddenColumns = ref(atStart());

  /**
   * Hides some columns, the others shown : a preset chosen.
   *
   * Args:
   *   hidden (Set): their keys.
   */
  function applyPreset(hidden) {
    hiddenColumns.value = hidden;
    if (!name) return;
    // Stored as { hidden, known } : `known` is every column key that existed when the choice
    // was saved. Without it a column added to the config later (a new defaultHidden field)
    // looks the same as one the user deliberately showed - both are simply "not hidden" - and
    // would come up visible instead of honouring its own defaultHidden. A legacy cookie (a bare
    // array, no `known`) is read as it is, without hiding anything retroactively.
    const kept = { hidden: [...hidden], known: columns().map((c) => c.key) };
    Helpers.setCookie(`dt_cols_${name}`, JSON.stringify(kept), 365);
  }

  /**
   * Hides a column, or shows it again.
   *
   * Args:
   *   key (string): the column.
   */
  function toggleColumn(key) {
    const hidden = new Set(hiddenColumns.value);
    if (!hidden.delete(key)) hidden.add(key);
    applyPreset(hidden);
  }

  return { hiddenColumns, toggleColumn, applyPreset };
}
