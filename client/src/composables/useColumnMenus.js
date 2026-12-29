/******************************************************************/
/*                                                                */
/*  The menus of a table's columns : a click on a header opens    */
/*  the one of its column (AppColumnMenu), to sort by it and to   */
/*  filter by it. Shared by every table : BsDataTable,            */
/*  AppLinkedTable, the jobs list, the audit log and server log.  */
/*                                                                */
/******************************************************************/
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isSortable } from '@/lib/dataTable';
import { EMPTY_CELL, pillColour } from '@/lib/tableCells';
import { filterKind, isFiltered, noFilter, passes, valueOf } from '@/lib/columnFilter';

/**
 * The order and the filters of a table's columns, and the menu open.
 *
 * Args:
 *   options (object):
 *     columns: () => the columns shown ; the filter of one hidden waits until it shows again.
 *     rows: () => the rows before the columns' filters (the page's search already applied).
 *     textOf: (row, col) => a cell's text.
 *     htmlOf: (row, col) => its markup, for a column that has some : a value that is a pill in the table is
 *       the same pill in the menu.
 *     onSorted: () => called when the order changed (a table the server sorts).
 *     sortKey, sortDir (Ref): the order, for a page that holds it itself ; its own by default.
 *   A column whose rows the server filters says its menu itself, col.menu : { kind, filtered,
 *   filter, values, chosen, onFilter(filter), onChoose(value) }, as AppColumnMenu takes them.
 *
 * Returns:
 *   object: { sortKey, sortDir, sortBy, menu, headOf, filterRows, isColumnFiltered, anyFiltered,
 *     filters } -
 *     sortKey, sortDir: the column sorted by (null : none) and its direction (1, -1) ;
 *     headOf(col): the attributes of a column's <th> ; menu: the props and handlers of
 *     AppColumnMenu, null while none is open ; filterRows(rows): the rows every filter keeps.
 */
export function useColumnMenus({
  columns,
  rows,
  textOf,
  htmlOf = () => '',
  onSorted = () => {},
  sortKey = ref(null),
  sortDir = ref(1),
}) {
  const { t } = useI18n();
  const filters = ref({});
  // the column whose menu is open and its header, which the menu hangs from
  const open = ref(null);
  const yesNo = computed(() => ({ yes: t('common.yes'), no: t('common.no') }));

  const isColumnFiltered = (col) => (col.menu ? !!col.menu.filtered : isFiltered(filters.value[col.key]));
  const anyFiltered = computed(() => columns().some(isColumnFiltered));

  /**
   * The rows the columns' filters keep.
   *
   * Args:
   *   list (object[]): the rows.
   *   except (string|null): a column whose filter is left aside.
   *
   * Returns:
   *   object[]: those kept (the same list when nothing is filtered).
   */
  function filterRows(list, except = null) {
    const active = columns().filter((col) => !col.menu && col.key !== except && isColumnFiltered(col));
    if (!active.length) return list;
    return list.filter((row) => active.every((col) => passes(row, col, filters.value[col.key], textOf, yesNo.value)));
  }

  /**
   * The values a column's menu offers : as in a spreadsheet, only those the other columns' filters leave.
   *
   * Args:
   *   col (object): the column.
   *
   * Returns:
   *   object[]: { value, label, pill (its colour, '' for one that is no pill) }, in order.
   */
  function valuesOf(col) {
    const found = new Map();
    for (const row of filterRows(rows(), col.key)) {
      const value = valueOf(row, col, textOf, yesNo.value);
      if (found.has(value)) continue;
      const pill = value === EMPTY_CELL ? '' : col.filterPill ? col.filterPill(row) : pillColour(htmlOf(row, col));
      found.set(value, { value, label: value, pill });
    }
    return [...found.values()].sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }),
    );
  }

  /**
   * Sorts by a column ; the order it already has is taken off, back to the table's own.
   *
   * Args:
   *   key (string): the column.
   *   dir (number): 1 ascending, -1 descending.
   */
  function sortBy(key, dir) {
    const same = sortKey.value === key && sortDir.value === dir;
    sortKey.value = same ? null : key;
    sortDir.value = same ? 1 : dir;
    onSorted();
  }

  /**
   * Opens a column's menu, or closes it when it is the one open.
   *
   * Args:
   *   col (object): the column.
   *   anchor (HTMLElement): its header.
   */
  function toggleMenu(col, anchor) {
    if (open.value?.key === col.key) {
      open.value = null;
      return;
    }
    // what it filters by : as the filter it has, else from the rows
    const kind = col.menu?.kind || filters.value[col.key]?.kind || filterKind(col, rows(), textOf);
    open.value = { key: col.key, anchor, kind };
  }

  /**
   * The attributes of a column's header : what opens its menu, by mouse and keyboard, and its
   * order for a screen reader. None for a column without a name (a caret's, a row menu's).
   *
   * Args:
   *   col (object): the column.
   *
   * Returns:
   *   object: to bind on the <th>.
   */
  function headOf(col) {
    if (!isSortable(col)) return {};
    const toggle = (event) => toggleMenu(col, event.currentTarget);
    return {
      class: 'af-col-head',
      tabindex: 0,
      'aria-haspopup': 'dialog',
      'aria-expanded': open.value?.key === col.key ? 'true' : 'false',
      'aria-sort': sortKey.value !== col.key ? 'none' : sortDir.value === 1 ? 'ascending' : 'descending',
      onClick: toggle,
      onKeydown: (event) => {
        if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        toggle(event);
      },
    };
  }

  const menu = computed(() => {
    const col = open.value && columns().find((c) => c.key === open.value.key);
    if (!col) return null;
    const { anchor, kind } = open.value;
    const close = () => (open.value = null);
    return {
      key: col.key,
      anchor,
      kind,
      label: col.label,
      unit: col.unit?.label || '',
      dir: sortKey.value === col.key ? sortDir.value : 0,
      filter: filters.value[col.key] || noFilter(kind),
      values: kind === 'values' ? valuesOf(col) : [],
      onSort: (dir) => {
        sortBy(col.key, dir);
        close();
      },
      onFilter: (filter) => {
        filters.value = { ...filters.value, [col.key]: filter };
      },
      onClose: close,
      ...col.menu,
      // one of its values picked : done
      onChoose: (value) => {
        col.menu?.onChoose(value);
        close();
      },
    };
  });

  return { sortKey, sortDir, sortBy, filters, menu, headOf, filterRows, isColumnFiltered, anyFiltered };
}
