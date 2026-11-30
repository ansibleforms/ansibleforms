/******************************************************************/
/*                                                                */
/*  An enum row's detail (detailView) : the row's template filled */
/*  (detailTemplate, markdown with $(column) placeholders), or    */
/*  the row on its side, a name and its value per column          */
/*  (detailColumns, all its columns by default).                  */
/*                                                                */
/*  A template's placeholders are filled with the row's values    */
/*  html encoded, and the markdown made html goes through the     */
/*  app's sanitizer : a row's data never becomes markup, the      */
/*  form author's template only what the sanitizer allows.        */
/*                                                                */
/******************************************************************/

import Helpers from '@/lib/Helpers';
import { renderMarkdown } from '@/lib/markdown';

/**
 * A value as text : an object or a list as JSON, nothing as ''.
 *
 * Args:
 *   value (any): the value.
 *
 * Returns:
 *   string: its text.
 */
export function valueText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * A template's placeholders filled from a row : $(column), $(a.b[0].c) ; $(.) the row itself (a
 * row that is not an object). Each value html encoded ; a path the row lacks left as it was.
 *
 * Args:
 *   template (string): the template.
 *   row (any): the row.
 *
 * Returns:
 *   string: the template filled.
 */
export function fillTemplate(template, row) {
  if (!template || typeof template !== 'string') return '';
  return template.replace(/\$\(([^)]+)\)/g, (whole, path) => {
    const p = path.trim();
    let value;
    if (p === '.') {
      value = row;
    } else {
      if (!row || typeof row !== 'object') return whole;
      try {
        value = Helpers.replacePlaceholders(p, row);
      } catch {
        return whole;
      }
      if (value === undefined) return whole;
    }
    return Helpers.htmlEncode(valueText(value));
  });
}

/**
 * A template made the detail's html : filled from the row, markdown made html, sanitized.
 *
 * Args:
 *   template (string): the template (markdown, html inside allowed).
 *   row (any): the row.
 *
 * Returns:
 *   string: html, ready for v-html.
 */
export function renderDetail(template, row) {
  return renderMarkdown(fillTemplate(template, row));
}

/**
 * The row on its side : per column its name and its value - a list of objects as a small table
 * (the columns of all its rows), another object or a list as JSON, the rest as text.
 *
 * Args:
 *   row (any): the row.
 *   columns (string[]): the columns shown, in order ; empty, all the row's.
 *
 * Returns:
 *   object[]: each { key, kind: 'text'|'table', text } or { key, kind: 'table', columns, rows }.
 */
export function detailEntries(row, columns = []) {
  if (row === null || row === undefined) return [];
  if (typeof row !== 'object' || Array.isArray(row)) return [{ key: '', kind: 'text', text: valueText(row) }];
  const keys = columns && columns.length ? columns.filter((c) => c in row) : Object.keys(row);
  return keys.map((key) => {
    const value = row[key];
    if (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((v) => v && typeof v === 'object' && !Array.isArray(v))
    ) {
      const cols = [];
      for (const v of value) for (const k of Object.keys(v)) if (!cols.includes(k)) cols.push(k);
      return {
        key,
        kind: 'table',
        columns: cols,
        rows: value.map((v) => cols.map((c) => valueText(v[c]))),
      };
    }
    return { key, kind: 'text', text: valueText(value) };
  });
}

export default { valueText, fillTemplate, renderDetail, detailEntries };
