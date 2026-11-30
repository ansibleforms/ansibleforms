/******************************************************************/
/*                                                                */
/*  An enum field's rows as a tree (childrenColumn) : a row holds */
/*  its child rows in one of its keys, as deep as the data goes.  */
/*                                                                */
/*  The tree is laid out flat, depth first : each row gets one    */
/*  index across all levels, which the selection goes by, its     */
/*  level (0 the top) and its parent's index (-1 for a top row).  */
/*  Its children follow it, before its next sibling.              */
/*                                                                */
/******************************************************************/

/**
 * The tree laid out flat, depth first.
 *
 * Args:
 *   values (any[]): the field's rows (the top level).
 *   childrenColumn (string): the key holding a row's child rows.
 *
 * Returns:
 *   object[]: each { index, value, level, parentIndex, hasChildren } ; index is its place in this list.
 */
export function flattenTree(values, childrenColumn) {
  const rows = [];
  const walk = (list, level, parentIndex) => {
    for (const value of list || []) {
      const children =
        value && typeof value === 'object' && Array.isArray(value[childrenColumn]) ? value[childrenColumn] : [];
      const row = { index: rows.length, value, level, parentIndex, hasChildren: children.length > 0 };
      rows.push(row);
      walk(children, level + 1, row.index);
    }
  };
  walk(Array.isArray(values) ? values : [], 0, -1);
  return rows;
}

/**
 * The columns of all rows, on every level, in the order first met ; the children's key left out.
 *
 * Args:
 *   rows (object[]): the flat tree (flattenTree).
 *   childrenColumn (string): the key holding a row's child rows.
 *
 * Returns:
 *   string[]: the columns.
 */
export function treeLabels(rows, childrenColumn) {
  const labels = [];
  for (const row of rows) {
    if (!row.value || typeof row.value !== 'object') continue;
    for (const key of Object.keys(row.value)) {
      if (key !== childrenColumn && !labels.includes(key)) labels.push(key);
    }
  }
  return labels;
}

/**
 * Whether a row's cells hold a text searched for : any of the columns, regardless of case. A
 * row that is not an object is searched as a whole ; a column it lacks does not match.
 *
 * Args:
 *   value (any): the row.
 *   cols (string[]): the columns searched.
 *   search (string): the text.
 *
 * Returns:
 *   boolean: true when it does.
 */
export function rowMatches(value, cols, search) {
  const q = String(search).toLowerCase();
  if (value === null || value === undefined) return false;
  if (typeof value !== 'object') return String(value).toLowerCase().includes(q);
  return cols.some((col) => {
    const cell = value[col];
    if (cell === null || cell === undefined || typeof cell === 'object') return false;
    return String(cell).toLowerCase().includes(q);
  });
}

/**
 * The rows shown : a row is shown when all its ancestors are open. A row is open when it was
 * unfolded (expanded), or, while searching, when one of its descendants matches. While
 * searching, a row is shown only when it, or one of its descendants, matches - or when its
 * parent was unfolded by hand (all its children then show).
 *
 * Args:
 *   rows (object[]): the flat tree (flattenTree).
 *   expanded (object): the rows unfolded by hand, { index: true }.
 *   matches (function|null): whether a row matches the search, null when not searching.
 *
 * Returns:
 *   object[]: the rows shown, in order, each a copy with `open` (whether it shows its children).
 */
export function visibleTreeRows(rows, expanded = {}, matches = null) {
  const match = [];
  const descendantMatch = [];
  if (matches) {
    rows.forEach((row) => (match[row.index] = !!matches(row.value)));
    // children come after their parent : from the end up, each passes on to its parent
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if ((match[row.index] || descendantMatch[row.index]) && row.parentIndex >= 0) {
        descendantMatch[row.parentIndex] = true;
      }
    }
  }
  const open = (index) => !!expanded[index] || (!!matches && !!descendantMatch[index]);
  const shown = [];
  const isShown = [];
  for (const row of rows) {
    const p = row.parentIndex;
    let show = p < 0 || (isShown[p] && open(p));
    if (show && matches) {
      show = match[row.index] || descendantMatch[row.index] || (p >= 0 && !!expanded[p]);
    }
    isShown[row.index] = show;
    if (show) shown.push({ ...row, open: row.hasChildren && open(row.index) });
  }
  return shown;
}

/**
 * The indexes of a row's ancestors, its parent first.
 *
 * Args:
 *   rows (object[]): the flat tree (flattenTree).
 *   index (number): the row.
 *
 * Returns:
 *   number[]: its ancestors.
 */
export function ancestorsOf(rows, index) {
  const out = [];
  let p = rows[index] ? rows[index].parentIndex : -1;
  while (p >= 0) {
    out.push(p);
    p = rows[p].parentIndex;
  }
  return out;
}

/**
 * Per row, the rows below it, on any level, that may be selected : what a group's box (a row
 * that may not be selected itself) selects.
 *
 * Args:
 *   rows (object[]): the flat tree (flattenTree).
 *   isSelectable (function): whether a row, by its index, may be selected.
 *
 * Returns:
 *   number[][]: per row's index, the indexes below it that may be selected, in order.
 */
export function selectableBelow(rows, isSelectable) {
  const below = rows.map(() => []);
  for (const row of rows) {
    if (!isSelectable(row.index)) continue;
    for (const p of ancestorsOf(rows, row.index)) below[p].push(row.index);
  }
  return below;
}

/**
 * The state of a group's box : 'all' of its rows selected, 'some', or 'none' (also when it has none).
 *
 * Args:
 *   targets (number[]): the rows it acts on.
 *   selected (object): the rows selected, { index: true }.
 *
 * Returns:
 *   string: 'all', 'some' or 'none'.
 */
export function groupState(targets, selected) {
  const count = targets.filter((index) => selected[index]).length;
  return count === 0 ? 'none' : count === targets.length ? 'all' : 'some';
}

export default { flattenTree, treeLabels, rowMatches, visibleTreeRows, ancestorsOf, selectableBelow, groupState };
