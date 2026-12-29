/******************************************************************/
/*                                                                */
/*  What the jobs list asks the server (GET /api/v2/job/list) :   */
/*  its status, its search, its columns' filters and its order,   */
/*  with what only the page knows - the statuses in the language  */
/*  shown, the word for a check mode run, the time zone and the   */
/*  date format - so the server finds a job by what the list      */
/*  shows of it (server/src/lib/jobsQuery.js).                    */
/*                                                                */
/******************************************************************/
import Time from '@/lib/Time';
import { isFiltered } from '@/lib/columnFilter';

// every status a job can have
export const JOB_STATUSES = [
  'running',
  'paused',
  'approve',
  'success',
  'warning',
  'failed',
  'aborted',
  'rejected',
  'abandoned',
];

// how each column's menu filters ; the others by their values
export const FILTER_KINDS = { id: 'number', start: 'date', end: 'date', duration: 'number' };

// a request's address has its limits : past this many characters of values left out, those kept are
// sent instead
const LONG_LIST = 4000;

/**
 * The search as the server looks for it : without the clock's name at its end, which every time
 * shown has (2026-12-29 10:00:00 CET, as copied from the list).
 *
 * Args:
 *   text (string): what was typed.
 *
 * Returns:
 *   string: the text, trimmed.
 */
export function searchText(text) {
  const typed = String(text || '').trim();
  const last = typed.match(/^(.*\S)\s+(\S+)$/);
  return last && Time.clockNames().includes(last[2].toLowerCase()) ? last[1] : typed;
}

/**
 * A column's filter as the server takes it.
 *
 * Args:
 *   key (string): the column.
 *   filter (object): its filter (lib/columnFilter.js), hidden holding the values as the server
 *     names them (a status as it is stored).
 *   statusText (Function): (status) => its words.
 *   offered (string[]): the values its menu offered last.
 *
 * Returns:
 *   object: { hidden or only, text } or { from, to }.
 */
export function filterAsked(key, filter, statusText, offered = []) {
  if (FILTER_KINDS[key]) return { from: filter.from || '', to: filter.to || '' };
  const text = filter.text.trim();
  const hidden = [...filter.hidden];
  if (key === 'status') {
    // its words are the page's : those that do not hold the text are left out as those unticked
    const without = text
      ? JOB_STATUSES.filter((status) => !statusText(status).toLowerCase().includes(text.toLowerCase()))
      : [];
    return { hidden: [...new Set([...hidden, ...without])] };
  }
  if (offered.length && JSON.stringify(hidden).length > LONG_LIST)
    return { only: offered.filter((value) => !filter.hidden.has(value)), text };
  return { hidden, text };
}

/**
 * The jobs list's question.
 *
 * Args:
 *   list (object): status (the left menu's, or null), search (the text typed), columns (the keys of
 *     those shown : a hidden one neither searches nor filters), filters (by column), offered (the
 *     values each menu offered last, by column), sortKey and sortDir (1, -1).
 *   words (object): { t (vue-i18n's), statusText }.
 *
 * Returns:
 *   object: the request's parameters, those that are set.
 */
export function jobsListQuery({ status, search, columns, filters, offered = {}, sortKey, sortDir }, { t, statusText }) {
  const query = { check: t('jobs.checkModeShort'), timezone: Time.zone(), dateFormat: Time.datePattern() };
  if (status) query.status = status;
  const text = searchText(search);
  if (text) {
    query.search = text;
    query.columns = columns.join(',');
    query.statuses = JOB_STATUSES.filter((s) => statusText(s).toLowerCase().includes(text.toLowerCase())).join(',');
  }
  const asked = {};
  for (const key of columns)
    if (isFiltered(filters[key])) asked[key] = filterAsked(key, filters[key], statusText, offered[key]);
  if (Object.keys(asked).length) query.filters = JSON.stringify(asked);
  if (sortKey) {
    query.sort = sortKey;
    query.dir = sortDir === 1 ? 'asc' : 'desc';
  }
  return query;
}
