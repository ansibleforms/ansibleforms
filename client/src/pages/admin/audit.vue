<script setup>
import { ref, computed, onUnmounted, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { toast } from 'vue-sonner';
import axios from 'axios';
import Helpers from '@/lib/Helpers.js';
import { PILL } from '@/lib/tableCells';
import { capital, dayInstants } from '@/lib/period';
import { rememberListRows, pagedRows } from '@/lib/listSkeleton';
import { startPageSize, PAGE_SIZES } from '@/lib/tableFit';
import { tableSkeleton, pagerSkeleton } from '@/lib/pageSkeleton';
import { useRoute } from 'vue-router';
import { useAuditAction } from '@/composables/useAuditAction';
import { useColumnMenus } from '@/composables/useColumnMenus';
import { useHiddenColumns } from '@/composables/useHiddenColumns';
import { useInsight } from '@/composables/useInsight';
import { isFiltered, noFilter } from '@/lib/columnFilter';

const { t, locale } = useI18n();
// Actions are stored as machine strings ('settings.config.update') : the filter matches on them,
// the rows and the menus say them in words
const { actionLabel, actionText, outcomeText, searchParams } = useAuditAction();
const route = useRoute();
// the pager as it was when the page was last left, drawn grey until the first read
const keptPager = pagerSkeleton(route.path);

// ─── the figures and the chart ────────────────────────────────────────────────
// Those of the period picked, all of its entries (AppInsight, as the Insights pages) ; a day clicked
// in the chart shows its own, in the table too.
const insight = useInsight('/api/v2/audit/summary', () => t('audit.failedLoad'), {
  readsDay: true,
  kept: 'audit',
});
const { authenticated, day, period } = insight;
// (a pill's label begins with a capital by its style, a card's by itself)
const outcomeLabel = (key) => capital(t(`audit.${key}`), locale.value);
const number = (n) => new Intl.NumberFormat(locale.value).format(n);
// from the bottom of a day's bar : what did not go well, so it compares from day to day
const parts = computed(() => [
  { key: 'failure', label: outcomeLabel('outcomeFailure'), tone: 'red' },
  { key: 'denied', label: outcomeLabel('outcomeDenied'), tone: 'amber' },
  { key: 'success', label: outcomeLabel('outcomeSuccess'), tone: 'green' },
]);
const figures = computed(() => {
  const now = (day.value && insight.dayData.value) || insight.data.value;
  const before = day.value ? null : insight.previous.value;
  const figure = (label, of, better = '') => ({
    label,
    value: number(of(now)),
    now: of(now),
    before: before && of(before),
    beforeText: before ? number(of(before)) : '',
    better,
  });
  const sum =
    (...keys) =>
    (data) =>
      (data?.hours || []).reduce((all, hour) => all + keys.reduce((n, key) => n + hour[key], 0), 0);
  return [
    figure(t('audit.entries'), sum('success', 'failure', 'denied')),
    figure(t('sidebar.users'), (data) => data?.users || 0),
    figure(outcomeLabel('outcomeFailure'), sum('failure'), 'down'),
    figure(outcomeLabel('outcomeDenied'), sum('denied'), 'down'),
  ];
});

// ─── the table's page ─────────────────────────────────────────────────────────
const loading = ref(false);
const records = ref([]);
const total = ref(0);
const offset = ref(0);
// seeded to match BsPagination's :perPage below, so its first emit is a no-op rather
// than an immediate refetch at a different size
// the pager's size from the start (the one picked, else fitted the last time, else what the window
// holds), so the first read asks for that many and the pager's fit does not read again
const firstSize = startPageSize('audit', pagedRows(Infinity), PAGE_SIZES);
const pageSize = ref(firstSize);
// the (offset:limit) we last ASKED the server for. Comparing against what has already
// arrived is not enough : the pager can emit twice before the first response lands,
// and both emits would then pass the guard and fire duplicate requests.
const lastRequest = ref('');
const expanded = ref({});
const facets = ref({ actions: [], actors: [] });
// a failed load must not read as 'nothing has ever been recorded'
const loadFailed = ref(false);
// bumped to remount BsPagination so a filter change really does go back to page 1
const filterVersion = ref(0);

// ─── the filters ──────────────────────────────────────────────────────────────
// The search on the title line looks in every column ; each column's own filter is in its menu.
// The server filters : the table is read again as soon as what it is asked changes (askedFor).
const search = ref('');
// the search, once the typing pauses
const searched = ref('');
let searchTimer = null;
watch(search, (text) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => (searched.value = text.trim()), text ? 300 : 0);
});
const filterActor = ref('');
const filterAction = ref('');
const filterOutcome = ref('');
// a first and a last day, in the place of the period ; a day clicked in the chart in the place of both
const days = ref(noFilter('date'));
watch(days, (value) => isFiltered(value) && (day.value = null));
watch(day, (value) => value && (days.value = noFilter('date')));
watch(period, () => (days.value = noFilter('date')));

// A null-prototype map with an explicit fallback. A plain object literal resolves
// `constructor` and `__proto__` to inherited members, which are truthy - so a row with
// outcome 'constructor' handed a function to t() and blanked the entire table. And an
// unrecognised outcome must never be DISPLAYED AS SUCCESS in an audit trail.
// the outcome as a pill of the shared tables (styles/tables.scss, lib/tableCells.js)
const outcomeBadge = Object.assign(Object.create(null), {
  success: PILL.green,
  failure: PILL.red,
  denied: PILL.amber,
});

// ─── sorting ──────────────────────────────────────────────────────────────────
// Each header opens its column's menu, as every table's (composables/useColumnMenus.js) : its order
// and, for the columns the server filters by, the filter. No column
// sorted is the newest first, as always. The table is paged on the server, so the server sorts
// (sort, dir), on its whitelist of columns with the id as the tiebreaker, and filters ; the
// download follows both.

/**
 * The menu of a column with one value picked.
 *
 * Args:
 *   pick (Ref): the value picked, '' for all.
 *   values (object[]): those offered, { value, label, pill (AppColumnMenu) }.
 *
 * Returns:
 *   object: the column's menu.
 */
const choiceMenu = (pick, values) => ({
  kind: 'choice',
  filtered: !!pick.value,
  chosen: pick.value,
  values,
  onChoose: (value) => (pick.value = value),
});
// the columns, keyed as the server sorts by them ; keep : their width (the time never cut)
const columns = computed(() => [
  {
    key: 'time',
    label: t('audit.time'),
    keep: '',
    menu: {
      kind: 'date',
      filtered: isFiltered(days.value),
      filter: days.value,
      onFilter: (value) => (days.value = value),
    },
  },
  {
    key: 'actor',
    label: t('audit.actor'),
    menu: choiceMenu(
      filterActor,
      facets.value.actors.map((a) => ({ value: a, label: a })),
    ),
  },
  {
    key: 'action',
    label: t('audit.action'),
    menu: choiceMenu(
      filterAction,
      facets.value.actions.map((a) => ({ value: a, label: actionLabel(a) })),
    ),
  },
  {
    key: 'outcome',
    label: t('audit.outcome'),
    keep: '9rem',
    menu: choiceMenu(
      filterOutcome,
      Object.keys(outcomeBadge).map((o) => ({ value: o, label: outcomeText(o), pill: outcomeBadge[o] })),
    ),
  },
  { key: 'ip', label: t('audit.ip'), keep: '10rem', menu: { kind: 'none' } },
]);
// the columns hidden with the Columns button : a hidden one's filter waits until it shows again
const { hiddenColumns, toggleColumn, applyPreset } = useHiddenColumns('audit', () => columns.value);
const visibleColumns = computed(() => columns.value.filter((c) => !hiddenColumns.value.has(c.key)));
const {
  sortKey,
  sortDir,
  menu: columnMenu,
  headOf,
  isColumnFiltered,
  anyFiltered,
} = useColumnMenus({ columns: () => visibleColumns.value, rows: () => [], textOf: () => '' });

function badgeClass(outcome) {
  return outcomeBadge[outcome] || PILL.grey;
}
// BsPagination is client side by design : it slices whatever dataList it is handed.
// The audit table is the one place in this app where loading every row is not an
// option, so it is fed the row INDEXES instead of the rows. It then renders the page
// buttons and the per-page selector exactly as every other table does, and the slice
// it emits tells us precisely which absolute rows to fetch from the server.
const pageIndexes = computed(() => Array.from({ length: total.value }, (_, i) => i));
// the rows shown, for the footer : 1-25 of 140
const pageRange = computed(() => {
  if (!total.value || !records.value.length) return t('dataTable.rangeOf', { from: 0, to: 0, total: total.value });
  return t('dataTable.rangeOf', {
    from: offset.value + 1,
    to: offset.value + records.value.length,
    total: total.value,
  });
});

async function onPageChange(slice, meta) {
  const nextOffset = slice.length ? slice[0] : 0;
  // The page size comes from the PAGER, not from the slice length.
  //
  // A slice shorter than the current size is ambiguous - it is either the last page or a
  // smaller size the user just chose - and the old `slice.length > pageSize` test resolved
  // that ambiguity one way only. So picking a LARGER size worked and picking a SMALLER one
  // did nothing: 10 is not > 25, the limit stayed 25, and the request was even suppressed
  // as a duplicate. The table then rendered 25 rows while the selector read 10, and every
  // page repeated 15 rows of the one before. BsPagination now reports its own state.
  const nextLimit = meta?.pageSize || (slice.length > pageSize.value ? slice.length : pageSize.value);
  // the pager re-emits whenever its slice recomputes - including immediately after
  // our own load() changed `total`. Without this guard that is an endless loop.
  if (`${nextOffset}:${nextLimit}` === lastRequest.value) return;
  offset.value = nextOffset;
  pageSize.value = nextLimit;
  await load();
}

/**
 * The days the table shows, as the server takes them, [from, to) : the day clicked in the chart, else
 * those of the Time column's menu, else the period.
 *
 * Returns:
 *   object: { from, to }, ISO, those that are set.
 */
function daysAsked() {
  const picked = insight.dayRange.value;
  if (picked) return { from: picked.from.toISOString(), to: picked.to.toISOString() };
  if (isFiltered(days.value) && !hiddenColumns.value.has('time')) {
    const { from, to } = days.value;
    return { from: from && dayInstants(from).from, to: to && dayInstants(to).to };
  }
  const { from, until, current } = period.value;
  return { from: from.toISOString(), to: current ? '' : until.toISOString() };
}

/**
 * The search, the filters and the order as the server takes them : the same for a page and for
 * the export, so the file holds what the table shows, all of it.
 *
 * Returns:
 *   URLSearchParams: search and what its words mean, actor, action, outcome, from and to, sort and
 *     dir, those that are set.
 */
function filterParams() {
  const shown = (key) => !hiddenColumns.value.has(key);
  const params = new URLSearchParams(searchParams(searched.value, facets.value.actions));
  if (filterActor.value && shown('actor')) params.set('actor', filterActor.value);
  if (filterAction.value && shown('action')) params.set('action', filterAction.value);
  if (filterOutcome.value && shown('outcome')) params.set('outcome', filterOutcome.value);
  const { from, to } = daysAsked();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (sortKey.value) {
    params.set('sort', sortKey.value);
    params.set('dir', sortDir.value === 1 ? 'asc' : 'desc');
  }
  return params;
}
const askedFor = computed(() => filterParams().toString());

// the audit table is the one place in this app where loading every row is not an
// option, so paging happens server side
// the reads asked, counted : an answer to an older one (typed on since) is dropped
let readCount = 0;
async function load() {
  const mine = ++readCount;
  loading.value = true;
  lastRequest.value = `${offset.value}:${pageSize.value}`;
  try {
    const params = filterParams();
    params.set('limit', String(pageSize.value));
    params.set('offset', String(offset.value));
    const res = await axios.get(`/api/v2/audit?${params.toString()}`);
    if (mine !== readCount) return;
    const data = res.data?.records !== undefined ? res.data : res.data?.result;
    records.value = data?.records || [];
    total.value = data?.total || 0;
    // how many, for the grey rows the next time it loads (lib/listSkeleton.js)
    rememberListRows('audit-log', records.value.length);
    loadFailed.value = false;
    // Recover from an offset past the end. The retention sweep (or another admin) can
    // shrink the table under us; the empty branch then unmounts BsPagination, which is
    // the only thing that could have moved the offset - so the page would sit on
    // "nothing recorded yet" for ever, Refresh included. Step back to the last page
    // that exists and re-fetch.
    if (records.value.length === 0 && total.value > 0 && offset.value >= total.value) {
      offset.value = Math.max(0, (Math.ceil(total.value / pageSize.value) - 1) * pageSize.value);
      loading.value = false;
      return await load();
    }
  } catch (err) {
    if (mine !== readCount) return;
    loadFailed.value = true;
    toast.error(Helpers.parseAxiosResponseError(err, t('audit.failedLoad')));
  } finally {
    if (mine === readCount) loading.value = false;
  }
}

async function loadFacets() {
  try {
    const res = await axios.get('/api/v2/audit/facets');
    facets.value = res.data?.actions !== undefined ? res.data : res.data?.result || { actions: [], actors: [] };
  } catch {
    facets.value = { actions: [], actors: [] };
  }
}

/**
 * Saves every entry the search and the filters keep, in the order shown, as a CSV file : all of
 * them, not only the page shown, so the server writes it.
 */
async function exportCsv() {
  try {
    await Helpers.downloadFile(`/api/v2/audit/download?${askedFor.value}`);
  } catch (err) {
    // the server's reason (downloadFile decodes its error body), else a translated fallback
    toast.error(Helpers.parseAxiosResponseError(err, t('common.downloadFailed')));
  }
}

// changing a filter has to reset to the first page, or you can end up on an offset
// past the end of the newly filtered set and see nothing
async function applyFilters() {
  offset.value = 0;
  // remounting the pager is what actually resets it : resetting `offset` alone left the
  // pager holding its old page, which it then re-emitted and overrode us with. Same
  // trick BsDataTable uses for its filter row.
  filterVersion.value++;
  await load();
}
watch(askedFor, () => authenticated.value && applyFilters());

// something searched or filtered : a table without rows then keeps its headers
const filtered = computed(() => !!searched.value || anyFiltered.value);
// nothing recorded, ever ; a period without an entry is said in the table, under its headers
const nothingYet = computed(() => !!insight.data.value && !insight.data.value.since);

/**
 * What an entry's row unfolds : its target as it is stored (the row may leave it out), then its
 * detail.
 *
 * Args:
 *   entry (object): the entry.
 *
 * Returns:
 *   object|null: what it unfolds ; null for nothing.
 */
function detailOf({ target, detail }) {
  if (!target) return detail || null;
  return { target, ...(detail && typeof detail === 'object' ? detail : detail ? { detail } : {}) };
}

function toggle(id) {
  expanded.value[id] = !expanded.value[id];
}

onUnmounted(() => clearTimeout(searchTimer));
// what the user may read is known : the first page
watch(authenticated, () => Promise.all([load(), loadFacets()]));
// Refresh : the figures, the table and what its menus offer
const refresh = () => Promise.all([insight.load(), load(), loadFacets()]);
</script>

<template>
  <AppInsight
    :insight="insight"
    name="audit-log"
    icon="clipboard-list"
    words="audit"
    :figures="figures"
    :parts="parts"
    :counts="insight.data.value?.hours || []"
    :refresh="refresh"
  >
    <!-- the search and the table's buttons on the title line, as every table's -->
    <template #controls>
      <BsSearch v-model="search" class="af-table-search" />
      <BsColumnPicker
        :columns="columns"
        :hidden="hiddenColumns"
        name="audit"
        buttonClass="btn-outline-primary"
        @toggle="toggleColumn"
        @apply="applyPreset"
      />
      <BsButton cssClass="text-nowrap" icon="file-csv" @click="exportCsv()">{{ t('dataTable.export') }}</BsButton>
    </template>
    <template #default>
      <!-- the first load : the table's rows as grey placeholders (a reload keeps them shown) -->
      <AppSkeleton
        v-if="loading && records.length === 0 && !filtered && !day"
        shape="table"
        v-bind="tableSkeleton(route.path, 'audit-log')"
      />
      <div v-else-if="loadFailed" class="text-center text-muted py-4">
        <div class="fw-bold">{{ t('audit.failedLoad') }}</div>
      </div>
      <div v-else-if="nothingYet && records.length === 0" class="text-center text-muted py-4">
        <div class="fw-bold">{{ t('audit.empty') }}</div>
        <small>{{ t('audit.emptyHint') }}</small>
      </div>
      <template v-else>
        <!-- the shared look of the tables (styles/tables.scss) : running to the card's
             edges, a grey header bar, the pager in a footer bar -->
        <!-- the menu of the column whose header was clicked -->
        <AppColumnMenu v-if="columnMenu" v-bind="columnMenu" />
        <div class="af-table-frame">
          <div class="table-responsive" style="overflow: visible">
            <table
              v-fit-columns="[...hiddenColumns].join()"
              class="table table-sm table-hover mb-0 af-table af-log-table"
            >
              <thead>
                <tr>
                  <template v-for="(col, index) in visibleColumns" :key="col.key">
                    <th
                      v-bind="headOf(col)"
                      :data-fit-keep="col.keep ?? null"
                      :style="{ userSelect: 'none', whiteSpace: 'nowrap' }"
                    >
                      {{ col.label }}
                      <AppColumnIcons :dir="sortKey === col.key ? sortDir : 0" :filtered="isColumnFiltered(col)" />
                    </th>
                    <!-- the row's detail unfolds : its caret after the first column, as the jobs list's (styles/tables.scss) -->
                    <th v-if="index === 0" class="af-expand-col"></th>
                  </template>
                  <th class="af-fit-spacer"></th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="!records.length">
                  <td :colspan="visibleColumns.length + 2" class="text-center text-muted py-4">
                    {{ filtered ? t('common.noFilterMatch') : t('common.noData') }}
                  </td>
                </tr>
                <template v-for="r in records" :key="r.id">
                  <tr class="audit-row">
                    <template v-for="(col, index) in visibleColumns" :key="col.key">
                      <td v-if="col.key === 'time'" class="font-monospace">
                        {{ Helpers.formatServerDate(r.created_at) }}
                      </td>
                      <td v-else-if="col.key === 'actor'">
                        <span v-if="r.actor">{{ r.actor }}</span>
                        <span v-else class="text-muted fst-italic">{{ t('audit.system') }}</span>
                      </td>
                      <!-- what was done, and on what -->
                      <td v-else-if="col.key === 'action'">{{ actionText(r) }}</td>
                      <td v-else-if="col.key === 'outcome'">
                        <span class="badge rounded-pill fw-semibold af-pill" :class="badgeClass(r.outcome)"
                          ><span class="af-pill-label">{{ outcomeText(r.outcome) }}</span></span
                        >
                      </td>
                      <td v-else class="font-monospace small text-muted">{{ r.ip }}</td>
                      <!-- a row with a detail unfolds it : right, down while open, as the jobs list's steps -->
                      <td
                        v-if="index === 0"
                        class="af-expand-col text-center"
                        :role="detailOf(r) ? 'button' : null"
                        @click="detailOf(r) && toggle(r.id)"
                      >
                        <FaIcon
                          v-if="detailOf(r)"
                          :icon="expanded[r.id] ? 'angle-down' : 'angle-right'"
                          :fixedwidth="true"
                        />
                      </td>
                    </template>
                    <td class="af-fit-spacer"></td>
                  </tr>
                  <tr v-if="expanded[r.id] && detailOf(r)">
                    <td :colspan="visibleColumns.length + 2" class="bg-body-tertiary">
                      <pre class="mb-0 font-monospace fs-6 audit-detail">{{
                        JSON.stringify(detailOf(r), null, 2)
                      }}</pre>
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </div>
      </template>
    </template>
    <!-- the pager : the rows shown, the page size and boxes, under the card as every table's -->
    <template #footer>
      <!-- the first read : the pager grey as it was left, not one page then all of them -->
      <AppSkeleton v-if="loading && records.length === 0 && keptPager" shape="pager" :pager="keptPager" />
      <div v-else class="af-table-pager">
        <span class="af-table-count">{{ pageRange }}</span>
        <BsPagination
          :key="filterVersion"
          :dataList="pageIndexes"
          :perPage="firstSize"
          :buttonsShown="7"
          name="audit"
          @change="onPageChange"
        />
      </div>
    </template>
  </AppInsight>
</template>

<style scoped>
/* the audit table : the shared look (styles/tables.scss) ; its detail row keeps its text
   whole and wrapped */
.audit-detail {
  white-space: pre-wrap;
  word-break: break-word;
  text-box: none;
}
.audit-row td {
  white-space: nowrap;
}
</style>
