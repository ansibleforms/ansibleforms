/******************************************************************/
/*                                                                */
/*  A table of a form's enum field (a dropdown table, a left-     */
/*  right selector) sorted by clicking a column's header : a      */
/*  first click sorts it A to Z (0 to 9), a second Z to A, a      */
/*  third goes back to the order the values came in (the          */
/*  expression's, the query's). Numbers sort as numbers, text as  */
/*  people read it (kvm-9 before kvm-10), empty cells always      */
/*  last.                                                         */
/*                                                                */
/*  Display only : each row keeps its index in the values, which  */
/*  the selection, the check all and the value sent go by. The    */
/*  rows are filtered first (the search box), then sorted.        */
/*                                                                */
/******************************************************************/
import { ref, computed, unref } from 'vue';

/**
 * Whether a cell is empty : nothing, null or an empty text.
 *
 * Args:
 *   x (any): the cell.
 *
 * Returns:
 *   boolean: true when it is.
 */
const isEmpty = (x) => x === undefined || x === null || (typeof x === 'string' && x.trim() === '');

/**
 * Compares two cells, A to Z : two numbers (or texts that are numbers) as numbers, else as text
 * with its numbers in it read as numbers (kvm-9 before kvm-10), regardless of case and accents.
 * Empty cells are not compared here (sortRows puts them last).
 *
 * Args:
 *   a (any): a cell.
 *   b (any): another.
 *
 * Returns:
 *   number: below 0 when a comes first, above 0 when b does, 0 when alike.
 */
export function compareCells(a, b) {
  const na = typeof a === 'number' ? a : Number(String(a).trim());
  const nb = typeof b === 'number' ? b : Number(String(b).trim());
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  const text = (x) => (typeof x === 'object' ? JSON.stringify(x) : String(x));
  return text(a).localeCompare(text(b), undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * The rows sorted by a column : its cells compared (compareCells), A to Z or Z to A, the empty
 * ones last either way ; rows alike keep the order they came in.
 *
 * Args:
 *   rows (object[]): the rows, each { index, value } (its place in the values, its object).
 *   column (string): the column ('' : the order they came in).
 *   dir (number): 1 A to Z, -1 Z to A, 0 the order they came in.
 *
 * Returns:
 *   object[]: a new list, the rows themselves unchanged.
 */
export function sortRows(rows, column, dir) {
  if (!column || !dir) return rows;
  const cell = (row) => (row.value && typeof row.value === 'object' ? row.value[column] : undefined);
  return [...rows].sort((x, y) => {
    const a = cell(x);
    const b = cell(y);
    const emptyA = isEmpty(a);
    const emptyB = isEmpty(b);
    if (emptyA || emptyB) return emptyA === emptyB ? x.index - y.index : emptyA ? 1 : -1;
    return compareCells(a, b) * dir || x.index - y.index;
  });
}

/**
 * The rows of a tree (an enum's childrenColumn) sorted by a column, each level on its own : the
 * siblings sorted (sortRows), each row followed by its own children, sorted the same way.
 *
 * Args:
 *   rows (object[]): the rows, depth first, each { index, value, parentIndex }.
 *   column (string): the column ('' : the order they came in).
 *   dir (number): 1 A to Z, -1 Z to A, 0 the order they came in.
 *
 * Returns:
 *   object[]: a new list, the rows themselves unchanged.
 */
export function sortTreeRows(rows, column, dir) {
  if (!column || !dir) return rows;
  const present = new Set(rows.map((row) => row.index));
  const children = new Map();
  const roots = [];
  for (const row of rows) {
    if (present.has(row.parentIndex)) {
      if (!children.has(row.parentIndex)) children.set(row.parentIndex, []);
      children.get(row.parentIndex).push(row);
    } else {
      roots.push(row);
    }
  }
  const out = [];
  const walk = (list) => {
    for (const row of sortRows(list, column, dir)) {
      out.push(row);
      walk(children.get(row.index) || []);
    }
  };
  walk(roots);
  return out;
}

/**
 * A table's sort by its headers.
 *
 * Args:
 *   rows (Ref|ComputedRef): the rows as shown before sorting (filtered), each { index, value }
 *     (a tree's also { level, parentIndex }).
 *   sortable (function): whether the headers sort (the field's sortable, true by default).
 *
 * Returns:
 *   object: { sortColumn, sortDir, toggleSort, sortIcon, sorted } :
 *     sortColumn, sortDir: the column sorted by and its direction (1, -1 ; '' and 0 : none) ;
 *     toggleSort(column): a header clicked : A to Z, Z to A, then the order they came in ;
 *     sortIcon(column): the arrow its header shows (caret-up, caret-down), '' for none ;
 *     sorted: the rows sorted.
 */
export function useColumnSort(rows, sortable = () => true) {
  const sortColumn = ref('');
  const sortDir = ref(0);

  function toggleSort(column) {
    if (!sortable()) return;
    if (sortColumn.value !== column) {
      sortColumn.value = column;
      sortDir.value = 1;
    } else if (sortDir.value === 1) {
      sortDir.value = -1;
    } else {
      sortColumn.value = '';
      sortDir.value = 0;
    }
  }

  // caret-up and caret-down, not sort-up and sort-down : those are the halves of the pair (sort),
  // drawn at its top or its bottom, so alone they sat high or low ; a caret is drawn in the middle
  const sortIcon = (column) =>
    sortColumn.value === column && sortDir.value ? (sortDir.value === 1 ? 'caret-up' : 'caret-down') : '';

  // rows of a tree (a level below the top) sort level by level, children kept under their parent
  const sorted = computed(() => {
    const list = unref(rows);
    if (!sortable()) return list;
    const sort = list.some((row) => row.level > 0) ? sortTreeRows : sortRows;
    return sort(list, sortColumn.value, sortDir.value);
  });

  return { sortColumn, sortDir, toggleSort, sortIcon, sorted };
}

export default useColumnSort;
