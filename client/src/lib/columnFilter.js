/******************************************************************/
/*                                                                */
/*  columnFilter : what the menu of a table's column (a click on  */
/*  its header) filters by, and which rows it keeps. The kind     */
/*  follows what the column shows :                               */
/*    values - its values as checkboxes, and a search over them   */
/*    number - from and to, in the column's unit when it has one  */
/*    date   - a first and a last day, on the user's time zone    */
/*                                                                */
/*  A column says its unit when its number is not shown as it is  */
/*  held : unit: { label: 'min', factor: 60 } for seconds shown   */
/*  as a duration, filtered in minutes. One whose cell shows      */
/*  other words than its text (a status pill) gives them :        */
/*  filterText(row). A value shown as a pill is one in the menu   */
/*  too : read from the cell's own markup, or, where a component  */
/*  draws it, its colour from filterPill(row) (statusPillFilter).     */
/*                                                                */
/******************************************************************/
import Time from '@/lib/Time';
import { EMPTY_CELL, statusColour } from '@/lib/tableCells';

// the units of the columns whose number is written in words
export const UNITS = {
  // seconds, written as a duration
  minutes: { label: 'min', factor: 60 },
  // minutes, written as a duration
  wholeMinutes: { label: 'min', factor: 1 },
  milliseconds: { label: 'ms', factor: 1 },
  // milliseconds, of what takes seconds
  seconds: { label: 's', factor: 1000 },
  // bytes, written in the size that suits them
  megabytes: { label: 'MB', factor: 1024 * 1024 },
  // a share of 100, and one of 1
  percent: { label: '%', factor: 1 },
  ratio: { label: '%', factor: 0.01 },
  // a number with words beside it (3 of 10)
  plain: { label: '', factor: 1 },
};

/**
 * A filter that keeps every row.
 *
 * Args:
 *   kind (string): values, number or date.
 *
 * Returns:
 *   object: { kind, hidden, text, from, to } - hidden : the values unticked ; text : the search ;
 *     from, to : a number or a day (YYYY-MM-DD) as typed, '' for none.
 */
export function noFilter(kind = 'values') {
  return { kind, hidden: new Set(), text: '', from: '', to: '' };
}

/**
 * How the calendar of a column's days marks today and opens : on the day it is on the clock of the
 * user's zone, which the rows show, not the browser's.
 *
 * Returns:
 *   object: the date picker's props.
 */
export function dayCalendar() {
  const today = Time.toWallClock(new Date(), Time.zone());
  return {
    noToday: true,
    startDate: today,
    ui: { dayClass: (date) => (date.toDateString() === today.toDateString() ? 'dp--today' : '') },
  };
}

const given = (bound) => bound !== null && bound !== undefined && String(bound).trim() !== '';

/**
 * Whether a filter leaves rows out (or could).
 *
 * Args:
 *   filter (object|undefined): the filter.
 *
 * Returns:
 *   boolean: true when something is unticked, searched or bounded.
 */
export function isFiltered(filter) {
  return !!filter && (filter.hidden.size > 0 || filter.text.trim() !== '' || given(filter.from) || given(filter.to));
}

// what a row holds in a column : what the column sorts by, else its field
const rawOf = (row, col) => (col.sortValue ? col.sortValue(row) : row[col.key]);

/**
 * What a column filters by, from what its rows show.
 *
 * Args:
 *   col (object): the column.
 *   rows (object[]): the rows.
 *   textOf (Function): (row, col) => the cell's text.
 *
 * Returns:
 *   string: values, number or date.
 */
export function filterKind(col, rows, textOf) {
  if (col.unit) return 'number';
  let numbers = 0;
  for (const row of rows) {
    const text = textOf(row, col).trim();
    if (!text || text === EMPTY_CELL) continue;
    const raw = rawOf(row, col);
    // a moment as the app writes it : one is enough (a token that never expires has none)
    if (raw && typeof raw !== 'boolean' && text === Time.format(raw)) return 'date';
    // a number as it is held, whatever its thousands separator
    if (
      typeof raw === 'number' &&
      /^[\d.,'\s-]+$/.test(text) &&
      text.replace(/\D/g, '') === String(raw).replace(/\D/g, '')
    )
      numbers += 1;
    else if (numbers) return 'values';
    else numbers = -Infinity;
  }
  return numbers > 0 ? 'number' : 'values';
}

/**
 * The value of a cell in the menu's list : its text, a dash for none ; yes or no for a tick.
 *
 * Args:
 *   row (object): the row.
 *   col (object): the column.
 *   textOf (Function): (row, col) => the cell's text.
 *   yesNo (object): { yes, no } - the words of a tick.
 *
 * Returns:
 *   string: the value.
 */
export function valueOf(row, col, textOf, yesNo) {
  const raw = row[col.key];
  const text = (col.filterText ? col.filterText(row) : textOf(row, col)).trim();
  if (col.type === 'checkbox' || (!text && typeof raw === 'boolean')) return raw ? yesNo.yes : yesNo.no;
  return text || EMPTY_CELL;
}

/**
 * How a column of statuses drawn by AppStatusPill filters : in the words and the colours of its pills.
 *
 * Args:
 *   statusText (Function): (status) => its words (useStatusText).
 *   key (string): the row's field that holds it.
 *
 * Returns:
 *   object: { filterText, filterPill }, of the column.
 */
export const statusPillFilter = (statusText, key = 'status') => ({
  filterText: (row) => statusText(row[key]),
  filterPill: (row) => statusColour(row[key]),
});

/**
 * Whether a row passes a column's filter.
 *
 * Args:
 *   row (object): the row.
 *   col (object): the column.
 *   filter (object): its filter (noFilter).
 *   textOf (Function): (row, col) => the cell's text.
 *   yesNo (object): { yes, no } - the words of a tick.
 *
 * Returns:
 *   boolean: true when it does.
 */
export function passes(row, col, filter, textOf, yesNo) {
  if (!isFiltered(filter)) return true;
  if (filter.kind === 'values') {
    const value = valueOf(row, col, textOf, yesNo);
    return !filter.hidden.has(value) && value.toLowerCase().includes(filter.text.trim().toLowerCase());
  }
  // a bound keeps no empty cell
  const text = textOf(row, col).trim();
  if (!text || text === EMPTY_CELL) return false;
  const raw = rawOf(row, col);
  if (filter.kind === 'date') {
    // the day it was on the clock of the user's zone, the one shown
    const day = raw ? Time.wallText(raw, Time.zone()).slice(0, 10) : '';
    return !!day && (!given(filter.from) || day >= filter.from) && (!given(filter.to) || day <= filter.to);
  }
  const value = Number(raw) / (col.unit?.factor ?? 1);
  return (!given(filter.from) || value >= Number(filter.from)) && (!given(filter.to) || value <= Number(filter.to));
}
