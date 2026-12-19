// Pure helpers of BsDataTable, here so they can be tested without mounting it.

// Numeric column filter : ">50", "<=20", "=0", "36", "10-50" (comma decimals ok).
// Returns a predicate, or null when the input is not a numeric expression - the caller
// then falls back to the plain "contains" text filter.
export function parseNumberFilter(raw) {
  const s = String(raw || '')
    .trim()
    .replace(/,/g, '.')
    .replace(/\s+/g, '');
  if (!s) return null;
  const range = s.match(/^(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)$/);
  if (range) {
    const a = Number(range[1]),
      b = Number(range[2]);
    const lo = Math.min(a, b),
      hi = Math.max(a, b);
    return (v) => v >= lo && v <= hi;
  }
  // a bare number means "equals" ("36,00" is 36)
  const op = s.match(/^(>=|<=|>|<|=)?(-?\d+(?:\.\d+)?)$/);
  if (!op) return null;
  const n = Number(op[2]);
  return {
    '>': (v) => v > n,
    '>=': (v) => v >= n,
    '<': (v) => v < n,
    '<=': (v) => v <= n,
    '=': (v) => Math.abs(v - n) < 0.005,
  }[op[1] || '='];
}

// The plain text of render() HTML, for filtering, sorting, tooltips and export. A tag-stripping
// regex is not enough : "<scr<script>ipt>" leaves "<script>" behind. DOMParser builds an inert
// document - no script runs, no image loads - and textContent is text, never markup, so callers
// must keep using it as text (a binding or a CSV cell, never v-html).
export function htmlToText(html) {
  const s = String(html ?? '');
  if (!/[<&]/.test(s)) return s;
  return new DOMParser().parseFromString(s, 'text/html').body.textContent || '';
}

const HTML_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'" };
export function csvCell(text) {
  let v = String(text ?? '').replace(/&(amp|lt|gt|quot|#x27|#39);/g, (m) => HTML_ENTITIES[m]);
  // a cell starting with = + - @ would run as a formula in Excel : keep it text. A plain
  // negative number is not a formula and stays a number.
  if (/^[=+\-@\t\r]/.test(v) && !/^-\d+([.,]\d+)?$/.test(v)) v = "'" + v;
  return /[",;\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

/**
 * Whether a column sorts : every column with a name does (a click on its header : A to Z, then Z
 * to A) ; one without (a caret's, a checkbox's, a row menu's) does not.
 *
 * Args:
 *   col (object): the column ({ key, label, ... }).
 *
 * Returns:
 *   boolean: true when its header sorts the rows.
 */
export function isSortable(col) {
  return !!col && String(col.label ?? '').trim() !== '';
}

/**
 * Two rows in a column's order : by its sortValue(row) when it has one (a date), else by its raw
 * value when both are numbers or yes / no, else by their text, alphabetically - case aside, and
 * "file2" before "file10".
 *
 * Args:
 *   a (object): a row.
 *   b (object): another row.
 *   col (object): the column sorted by.
 *   dir (number): 1 ascending (A to Z), -1 descending.
 *   textOf (Function): (row, col) => the cell's text.
 *
 * Returns:
 *   number: negative when a comes first, positive when b does, 0 when equal.
 */
export function compareRows(a, b, col, dir, textOf) {
  const raw = (row) => (col.sortValue ? col.sortValue(row) : row[col.key]);
  let ra = raw(a);
  let rb = raw(b);
  if (typeof ra === 'boolean') ra = Number(ra);
  if (typeof rb === 'boolean') rb = Number(rb);
  if (typeof ra === 'number' && typeof rb === 'number') return (ra - rb) * dir;
  const ta = String(textOf(a, col) ?? '');
  const tb = String(textOf(b, col) ?? '');
  return ta.localeCompare(tb, undefined, { numeric: true, sensitivity: 'base' }) * dir;
}

/**
 * Puts a list's columns in its own order (settings.columnOrder) : the columns it names take the
 * places they hold together, in its order ; the others keep theirs, and the fields (the dialog,
 * the record page) keep their own order.
 *
 * Args:
 *   columns (object[]): the columns, in their fields' order.
 *   order (string[]|undefined): the keys of the columns to reorder, in their order.
 *
 * Returns:
 *   object[]: the columns, reordered (the same array when there is no order).
 */
export function inColumnOrder(columns, order) {
  if (!Array.isArray(order) || !order.length) return columns;
  // the named columns, in the order given, put back one by one in the places they held
  const named = order.map((key) => columns.find((c) => c.key === key)).filter(Boolean);
  let next = 0;
  return columns.map((c) => (order.includes(c.key) ? named[next++] : c));
}

// the fields whose values a list never shows : the API never returns them
const SECRET_KEYS = new Set(['password', 'token', 'client_secret']);

/**
 * A list's columns from its fields (config/settings.js) : every field a possible column, so the
 * user can show it with the column picker ; a hidden field's column hidden by default. Left out :
 * a field that says so (noTable), a password-like one (the API never returns its value) and one
 * without a label (a record's output, kept for a dialog : the picker would list it blank). The
 * lists (AppAdminMulti) and Profile > Account (the user's own row) show the same columns.
 *
 * Args:
 *   fields (object[]): the list's fields.
 *   hooks (object): { selectRender(field) } - for a select field naming a parent list without a
 *     render of its own, the render showing that list's label for the value (the lists know their
 *     parent lists) ; none, its value as it is.
 *
 * Returns:
 *   object[]: the columns, as BsDataTable takes them.
 */
export function fieldColumns(fields, { selectRender } = {}) {
  return (fields || [])
    .filter((f) => !f.noTable && !SECRET_KEYS.has(f.key) && f.type !== 'password' && (f.columnLabel || f.label))
    .map((f) => {
      const col = {
        key: f.key,
        // a column may have a shorter title than its field in the dialog (Forms, not Use for forms ?)
        label: f.columnLabel || f.label,
        sortable: f.sortable !== false,
        filterable: f.filterable || false,
        mobileHidden: f.mobileHidden || false,
        // a field flagged hidden keeps that as the default visibility, but stays in the column
        // picker so users can show it when wanted
        defaultHidden: !!f.hidden,
      };
      // a field may set its column's width (a yes / no column as wide as its header)
      if (f.width) col.width = f.width;
      // and the table width it needs to be shown (a short column left out on a narrow screen)
      if (f.hideBelow) col.hideBelow = f.hideBelow;
      // and its alignment (a count : to the right)
      if (f.align) col.align = f.align;
      // how the column filters and sorts : a field can say so itself, and a checkbox or number
      // field gets the matching filter by default
      const filterType =
        f.filterType || (f.type === 'checkbox' ? 'boolean' : f.type === 'number' ? 'number' : undefined);
      if (filterType) col.filterType = filterType;
      if (typeof f.sortValue === 'function') col.sortValue = f.sortValue;
      // a field may bring its own cell renderer (see config/settings.js) : without it a datetime
      // column shows the raw value it was sent
      if (typeof f.render === 'function') {
        col.render = f.render;
      }
      // a field-level render wins : the select branch would otherwise silently overwrite one the
      // config deliberately supplied
      if (f.type === 'select' && f.parent && typeof f.render !== 'function' && selectRender) {
        col.render = selectRender(f);
      }
      // a yes / no column : a checkbox's, or a field's that says so (a radio of true / false)
      if (f.type === 'checkbox' || f.columnType === 'checkbox') {
        col.type = 'checkbox';
      }
      return col;
    });
}
