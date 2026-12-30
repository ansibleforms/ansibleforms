/******************************************************************/
/*                                                                */
/*  The jobs list, read from the server a page at a time          */
/*  (GET /api/v2/job/list) : the database searches, filters,      */
/*  sorts and counts, over every job kept, and the page holds     */
/*  only the rows it shows. The pager is fed the rows' numbers    */
/*  instead of the rows (as the user log's), so it pages the      */
/*  same.                                                         */
/*                                                                */
/******************************************************************/
import { computed, ref, shallowRef, watch } from 'vue';
import axios from 'axios';
import { pagedRows } from '@/lib/listSkeleton';
import { startPageSize, PAGE_SIZES } from '@/lib/tableFit';

/**
 * The jobs list.
 *
 * Args:
 *   options (object):
 *     query: (offered) => the question (lib/jobsListQuery.js jobsListQuery) ; offered : the values each
 *       column's menu offered last.
 *     shown: () => whether the list shows : a question changed while it does not waits for its next read.
 *     onError: (err) => called when a changed question could not be answered.
 *
 * Returns:
 *   object: { rows, steps, total, selectable, loaded, reading, page, firstSize, range, read,
 *     refresh, onPage, valuesOf, loadValues, readSelectable } -
 *     rows, steps: the main jobs of the page and their steps ; total: the jobs listed on all pages ;
 *     selectable: how many of them the user may tick ; range: { from, to }, the rows shown ;
 *     total, page, firstSize, onPage: the pager's (BsPagination) ; read({ find }): reads the page
 *     again, or the one that holds a job ; refresh(): reads it again for a change
 *     heard, once the read on its way has settled ; valuesOf: the values each column's menu offered last ;
 *     loadValues(column): reads them ; readSelectable(): every job Select all ticks,
 *     or null when the question changed meanwhile.
 */
export function useJobsList({ query, shown, onError }) {
  const rows = ref([]);
  const steps = ref([]);
  const total = ref(0);
  const selectable = ref(0);
  const offset = ref(0);
  const loaded = ref(false);
  const reading = ref(false);
  const valuesOf = shallowRef({});
  // the pager's size from the start (the one picked, else fitted the last time, else what the window
  // holds), so the first read asks for that many
  const firstSize = startPageSize('jobs', pagedRows(Infinity), PAGE_SIZES);
  const page = ref(1);
  const pageSize = ref(firstSize);

  const question = () => query(valuesOf.value);

  // the reads asked, counted : an answer to an older one (typed on since) is dropped
  let asked = 0;
  // the job whose page is looked for, until an answer has it : a live change that reads again
  // meanwhile looks for it too
  let sought = null;
  // a change heard while a read is on its way : read once that one has settled
  let changed = false;

  /**
   * Reads the page again, quietly : the rows shown stay until the new ones come.
   *
   * Args:
   *   options (object): { find } : a job, the page that holds it in the place of the one shown.
   *
   * Returns:
   *   Promise<void>: settles once read ; rejects when it could not be.
   */
  async function read({ find = null } = {}) {
    const mine = ++asked;
    if (find) sought = find;
    reading.value = true;
    try {
      const params = { ...question(), limit: pageSize.value, offset: (page.value - 1) * pageSize.value };
      if (sought) params.find = sought;
      const { data } = await axios.get('/api/v2/job/list', { params });
      if (mine !== asked) return;
      sought = null;
      rows.value = data.records || [];
      steps.value = data.steps || [];
      total.value = data.total || 0;
      selectable.value = data.selectable || 0;
      offset.value = data.offset || 0;
      // the page given : the last one when the list became shorter, the one that holds the job
      page.value = Math.floor(offset.value / pageSize.value) + 1;
      loaded.value = true;
    } catch (err) {
      if (mine === asked) throw err;
    } finally {
      if (mine === asked) {
        reading.value = false;
        if (changed) {
          changed = false;
          if (shown()) read().catch(() => {});
        }
      }
    }
  }

  /**
   * Reads the page again for a change heard (a job launched, its output...). While a read is on its way
   * it waits for that one and then reads once, however many changes came : a change a second would
   * otherwise drop every answer that takes longer. One that fails is left to the next change.
   *
   * Returns:
   *   Promise<void>: settles once read, or at once when it has to wait.
   */
  async function refresh() {
    if (reading.value) changed = true;
    else await read().catch(() => {});
  }

  // the search, a filter, the status or the order changed : the first page of what is asked now
  watch(
    () => JSON.stringify(question()),
    () => {
      page.value = 1;
      sought = null;
      if (shown() && loaded.value) read().catch(onError);
    },
  );

  /**
   * The pager moved, or its size changed.
   *
   * Args:
   *   slice (number[]): the rows' numbers.
   *   state (object): { page, pageSize }.
   */
  function onPage(slice, state) {
    if (!state || (state.page === page.value && state.pageSize === pageSize.value)) return;
    sought = null;
    page.value = state.page;
    pageSize.value = state.pageSize;
    read().catch(onError);
  }

  /**
   * Reads the values a column's menu offers : those the search and the other filters leave.
   *
   * Args:
   *   column (string): the column.
   *
   * Returns:
   *   Promise<void>: settles once read ; without an answer the menu offers those of last time.
   */
  async function loadValues(column) {
    try {
      const { data } = await axios.get(`/api/v2/job/list/values/${column}`, { params: question() });
      valuesOf.value = { ...valuesOf.value, [column]: data.values || [] };
    } catch {
      // the menu still sorts
    }
  }

  /**
   * Every job of the list the user may tick, on all its pages.
   *
   * Returns:
   *   Promise<object[]|null>: { id, form, status, user, user_type, job_type, abortable } ; null when the
   *     search, a filter or the status changed before the answer came : its jobs are not those listed.
   */
  async function readSelectable() {
    const params = question();
    const { data } = await axios.get('/api/v2/job/list/selectable', { params });
    return JSON.stringify(params) === JSON.stringify(question()) ? data.records || [] : null;
  }

  const range = computed(() =>
    rows.value.length ? { from: offset.value + 1, to: offset.value + rows.value.length } : { from: 0, to: 0 },
  );

  return {
    rows,
    steps,
    total,
    selectable,
    loaded,
    reading,
    page,
    firstSize,
    range,
    read,
    refresh,
    onPage,
    valuesOf,
    loadValues,
    readSelectable,
  };
}
