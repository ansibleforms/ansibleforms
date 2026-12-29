<script setup>
import axios from 'axios';
import { ref, onUnmounted, computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { toast } from 'vue-sonner';
import { useColumnMenus } from '@/composables/useColumnMenus';
import { useHiddenColumns } from '@/composables/useHiddenColumns';
import { useInsight } from '@/composables/useInsight';
import { saveCsv } from '@/lib/csvFile';
import Helpers from '@/lib/Helpers';
import { compareRows } from '@/lib/dataTable';
import { isFiltered, noFilter } from '@/lib/columnFilter';
import { dayName } from '@/lib/period';
import { useAppStore } from '@/stores/app';
import { rememberListRows, pagedRows } from '@/lib/listSkeleton';
import { tableSkeleton, pagerSkeleton } from '@/lib/pageSkeleton';
import { LEVELS, entryTime, parseLog, severityOf, shortRequest } from '@/lib/serverLog';
import { EMPTY_CELL, PILL, orEmpty } from '@/lib/tableCells';
import { startPageSize, PAGE_SIZES } from '@/lib/tableFit';

const { t, te, locale } = useI18n();
const route = useRoute();
const store = useAppStore();
// the pager as it was when the page was last left, drawn grey until the first read
const keptPager = pagerSkeleton(route.path);

const log = ref('');
const isLoading = ref(false);
// the log read once (or its read failed) : until then the table's rows as grey placeholders
const firstRead = ref(false);
const filter = ref('');
// the zone the log's times are written in (LOG_TZ), as the last read named it
const logZone = ref('');
// how many of the last lines it reads : the server's setting (LOG_VIEW_LINES, Settings > System >
// General > Logging, 1000 by default), so none is asked here ; the whole log is its download

// The filter is a REGEX, which is the useful thing for a log - but String.match compiles
// its string argument, so a half typed one ('[', '(', '*', 'a{2,1}') threw a SyntaxError
// from inside this computed and took the whole page down. You cannot type '[abc]' without
// passing through '['. Compile it once here: while it is not valid yet, fall back to a
// plain substring match so the list keeps narrowing as you type.
const filterMatcher = computed(() => {
  const f = filter.value;
  if (!f) return null;
  try {
    const re = new RegExp(f, 'i');
    return (text) => re.test(text);
  } catch {
    const needle = f.toLowerCase();
    return (text) => text.toLowerCase().includes(needle);
  }
});

// ─── the figures and the chart ────────────────────────────────────────────────
// Those of the period picked, all of its entries (AppInsight, as the Insights pages) ; a day clicked
// in the chart shows its own, and its last lines in the table. A day is the server's : its log files
// are named after them, so the days are asked for without a zone.
const localTime = (at) =>
  `${dayName(at)}T${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
const insight = useInsight('/api/v2/log/summary', () => t('logs.failedLoad'), {
  kept: 'log',
  zone: () => store.logTz,
  written: localTime,
});
const { authenticated, day, period } = insight;
const number = (n) => new Intl.NumberFormat(locale.value).format(n);
// from the bottom of a day's bar : the errors, so they compare from day to day ; each the colour of its
// level's badge, the others together
const parts = computed(() => [
  { key: 'errors', label: t('logs.errors'), tone: 'red' },
  { key: 'warnings', label: t('logs.warnings'), tone: 'amber' },
  { key: 'deprecated', label: t('logs.levels.deprecated'), tone: 'orange' },
  { key: 'others', label: t('logs.others'), tone: 'grey' },
]);
const figures = computed(() => {
  const now = (insight.data.value?.hours || []).filter((hour) => insight.inDay(hour.at));
  const before = (!day.value && insight.previous.value?.hours) || null;
  const figure = (label, keys, better = '') => {
    const of = (hours) => hours.reduce((all, hour) => all + keys.reduce((n, key) => n + hour[key], 0), 0);
    return {
      label,
      value: number(of(now)),
      now: of(now),
      before: before && of(before),
      beforeText: before ? number(of(before)) : '',
      better,
    };
  };
  return [
    figure(
      t('audit.entries'),
      parts.value.map((part) => part.key),
    ),
    figure(t('logs.errors'), ['errors'], 'down'),
    figure(t('logs.warnings'), ['warnings'], 'down'),
    figure(t('logs.levels.deprecated'), ['deprecated'], 'down'),
  ];
});

// ─── the days shown ───────────────────────────────────────────────────────────
// The last lines of the period, followed as they are written when today is one of its days ; or of the
// days of the Time column's menu, a first and a last, in its place ; or of the day clicked in the chart,
// in the place of both. Past days are read once, as they were left.
const days = ref(noFilter('date'));
watch(days, (value) => isFiltered(value) && (day.value = null));
watch(day, (value) => value && (days.value = noFilter('date')));
watch(period, () => (days.value = noFilter('date')));
// ─── the table ────────────────────────────────────────────────────────────────
// Each header opens its column's menu, as every table's (composables/useColumnMenus.js). The rows
// are all here (the last lines the server gives), so they are sorted, filtered and paged here.
const columns = computed(() => [
  {
    key: 'time',
    label: t('audit.time'),
    keep: '',
    sortValue: (row) => row.order,
    // the server reads the days asked
    menu: {
      kind: 'date',
      filtered: isFiltered(days.value),
      filter: days.value,
      onFilter: (value) => (days.value = value),
    },
  },
  {
    key: 'level',
    label: t('logs.level'),
    keep: '9rem',
    sortValue: (row) => severityOf(row.level),
    filterPill: (row) => levelColour(row.level),
  },
  { key: 'message', label: t('logs.message') },
]);

/**
 * A level in the page's language ; one that is not known, as it is written.
 *
 * Args:
 *   level (string): the level.
 *
 * Returns:
 *   string: its name.
 */
function levelText(level) {
  return level && te(`logs.levels.${level}`) ? t(`logs.levels.${level}`) : level;
}
// its pill's colour, in the table and in its column's menu
const levelColour = (level) => LEVELS[level] || PILL.grey;
// a cell's text, for the filters and the order
const textOf = (row, col) => {
  if (col.key === 'time') return entryTime(row, logZone.value);
  return col.key === 'level' ? levelText(row.level) : String(row[col.key] ?? '');
};

// the columns hidden with the Columns button : a hidden one's filter waits until it shows again
const { hiddenColumns, toggleColumn, applyPreset } = useHiddenColumns('server-log', () => columns.value);
const visibleColumns = computed(() => columns.value.filter((c) => !hiddenColumns.value.has(c.key)));
const daysAsked = computed(() => {
  if (day.value) {
    const name = dayName(day.value);
    // (an hour, when the chart has those of a single day)
    const hour = insight.shownPeriod.value.days === 1 ? day.value.getHours() : undefined;
    return { from: name, to: name, hour };
  }
  if (isFiltered(days.value) && !hiddenColumns.value.has('time')) return { from: days.value.from, to: days.value.to };
  const { from, until, current } = period.value;
  return { from: dayName(from), to: current ? '' : dayName(new Date(until - 1)) };
});
// today is one of them
const live = computed(() => {
  const { from, to, hour } = daysAsked.value;
  const today = dayName(insight.clock());
  if (hour !== undefined && hour !== insight.clock().getHours()) return false;
  return (!from || from <= today) && (!to || to >= today);
});

// the newest first, as the audit log
const entries = computed(() => parseLog(log.value).reverse());
// those the search keeps : it looks in every column as it is shown, and in the whole entry (its
// request, its other lines)
const searched = computed(() => {
  const match = filterMatcher.value;
  return match
    ? entries.value.filter((row) => match(`${columns.value.map((col) => textOf(row, col)).join(' ')} ${row.raw}`))
    : entries.value;
});
const {
  sortKey,
  sortDir,
  filters,
  menu: columnMenu,
  headOf,
  filterRows,
  isColumnFiltered,
  anyFiltered,
} = useColumnMenus({ columns: () => visibleColumns.value, rows: () => searched.value, textOf });
// then those the columns' filters keep, in the order asked
const rows = computed(() => {
  const kept = filterRows(searched.value);
  const col = columns.value.find((c) => c.key === sortKey.value);
  return col ? [...kept].sort((a, b) => compareRows(a, b, col, sortDir.value, textOf)) : kept;
});

// ─── the page shown ───────────────────────────────────────────────────────────
const firstSize = startPageSize('server-log', pagedRows(Infinity), PAGE_SIZES);
const shown = ref({ rows: [], page: 1, from: 0 });
// bumped to remount BsPagination, so another search, filter or order goes back to page 1
const pagerVersion = ref(0);
watch([filter, filters, sortKey, sortDir, daysAsked], () => pagerVersion.value++);

/**
 * The pager changed page, size or rows : the rows of its page.
 *
 * Args:
 *   list (object[]): the rows.
 *   state (object): { page, pageSize }.
 */
function onPage(list, state) {
  shown.value = { rows: list, page: state.page, from: (state.page - 1) * state.pageSize + 1 };
  // how many, for the grey rows the next time it loads (lib/listSkeleton.js)
  if (firstRead.value) rememberListRows('server-log', list.length);
}
// the rows shown, for the footer : 1-20 of 1000
const pageRange = computed(() => {
  const total = rows.value.length;
  const { from, rows: list } = shown.value;
  if (!total || !list.length) return t('dataTable.rangeOf', { from: 0, to: 0, total });
  return t('dataTable.rangeOf', { from, to: from + list.length - 1, total });
});

// ─── following the log ────────────────────────────────────────────────────────
// The log is read again every 2 seconds : its new lines come at the top of the table. While older
// ones are read (another page, the table's top scrolled away) they wait, so no row
// moves under the reader, and AppFollowButton says so and brings them. A failing read does not
// stop it : it is said once, then tried again later and later (doubling up to 30 seconds), and the
// reading goes on at its pace as soon as one answers ; Refresh tries at once.
const POLL_MS = 2000;
const MAX_BACKOFF_MS = 30000;
// the head of the table in view (watched below)
const topShown = ref(true);
const reading = computed(() => shown.value.page > 1 || !topShown.value);
// the newer log that waits, null for none
const waiting = ref(null);

/**
 * Shows a log read.
 *
 * Args:
 *   text (string): its lines.
 */
function show(text) {
  waiting.value = null;
  if (text !== log.value) log.value = text;
}
// back at the top : what waited comes
watch(reading, (now) => {
  if (!now && waiting.value !== null) show(waiting.value);
});

/**
 * Back to the newest lines, those that waited with them : AppFollowButton's click.
 */
function toNewest() {
  pagerVersion.value++;
  if (waiting.value !== null) show(waiting.value);
  tableTop.value?.scrollIntoView({ block: 'end' });
}

// the element just above the table : out of view, the reader has scrolled down
const tableTop = ref(null);
const topObserver = new IntersectionObserver((seen) => (topShown.value = seen[seen.length - 1].isIntersecting));
watch(tableTop, (el, before) => {
  if (before) topObserver.unobserve(before);
  if (el) topObserver.observe(el);
  else topShown.value = true;
});

let pollTimer = null;
let stopped = false;
// the reads that failed in a row : 0 while it answers
let failures = 0;
// the reads asked, counted : an answer to an older one (other days, picked since) is dropped
let readCount = 0;

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}

/**
 * Plans the next read : in 2 seconds, or later after failed reads (2 s doubled per failure,
 * at most 30 s).
 */
function schedulePoll() {
  stopPolling();
  if (stopped) return;
  const delay = failures ? Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS) : POLL_MS;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    load();
  }, delay);
}

/**
 * Reads the last lines of the days shown, then plans the next read while today is among them.
 *
 * Args:
 *   force (boolean): Refresh, the first read or other days picked : read now, even while the tab
 *     is hidden or a read of other days is still under way (its answer is then dropped).
 */
async function load(force = false) {
  if (isLoading.value && !force) return;
  // a hidden tab reads nothing : the next visible poll catches up
  if (!force && document.hidden) return schedulePoll();
  const mine = ++readCount;
  stopPolling();
  isLoading.value = true;
  try {
    // step 1 : the days shown
    const { from, to, hour } = daysAsked.value;
    const result = await axios.get('/api/v2/log', { params: { from: from || undefined, to: to || undefined, hour } });
    // other days were picked while it was read : its answer is not theirs
    if (mine !== readCount) return;
    // step 2 : the log's zone, and the lines ; they wait while older ones are read
    logZone.value = result.headers?.['x-log-timezone'] || '';
    if (result.data != '...') {
      const text = String(result.data ?? '');
      if (force || !firstRead.value || !reading.value) show(text);
      else if (text !== log.value) waiting.value = text;
    }
    failures = 0;
  } catch (err) {
    if (mine !== readCount) return;
    // said once per run of failures (not every few seconds), then tried again later
    if (!stopped && (failures === 0 || force)) toast.error(Helpers.parseAxiosResponseError(err));
    failures++;
  } finally {
    // always released, also when the server answered the "..." placeholder ; by the latest read
    if (mine === readCount) {
      isLoading.value = false;
      firstRead.value = true;
    }
  }
  // past days are read once ; today goes on being read
  if (mine === readCount && live.value) schedulePoll();
}

// other days : their lines take the others' place as they come (the table stays, its menu open for
// the other day), and what waited is not theirs
watch(
  () => JSON.stringify(daysAsked.value),
  () => {
    waiting.value = null;
    if (authenticated.value) load(true);
  },
);

/**
 * Saves the lines the search and the filters keep, in the order shown, as a CSV file : each with
 * its whole request.
 */
function exportCsv() {
  saveCsv(
    'server-log',
    [...columns.value.map((col) => col.label), t('logs.request')],
    rows.value.map((row) => [...columns.value.map((col) => textOf(row, col)), row.requestId || '']),
  );
}
// what the user may read is known : the first lines
watch(authenticated, () => load(true));
// Refresh : the figures and the lines
const refresh = () => Promise.all([insight.load(), load(true)]);
// the figures follow the log too, at a slower pace
const FIGURES_MS = 60000;
const figuresTimer = setInterval(() => authenticated.value && !document.hidden && insight.load(true), FIGURES_MS);
onUnmounted(() => {
  clearInterval(figuresTimer);
  stopped = true;
  stopPolling();
  topObserver.disconnect();
});
</script>
<template>
  <AppInsight
    :insight="insight"
    name="server-log"
    icon="file-lines"
    words="logs"
    :figures="figures"
    :parts="parts"
    :counts="insight.data.value?.hours || []"
    :refresh="refresh"
  >
    <!-- the search and the table's buttons on the title line, as every table's -->
    <template #controls>
      <BsSearch v-model="filter" class="af-table-search" />
      <BsColumnPicker
        :columns="columns"
        :hidden="hiddenColumns"
        name="server-log"
        buttonClass="btn-outline-primary"
        @toggle="toggleColumn"
        @apply="applyPreset"
      />
      <BsButton cssClass="text-nowrap" icon="file-csv" @click="exportCsv()">{{ t('dataTable.export') }}</BsButton>
    </template>
    <template #default>
      <!-- the first read : the table's rows as grey placeholders, where they come -->
      <AppSkeleton v-if="!firstRead" shape="table" v-bind="tableSkeleton(route.path, 'server-log')" />
      <template v-else>
        <!-- the menu of the column whose header was clicked -->
        <AppColumnMenu v-if="columnMenu" v-bind="columnMenu" />
        <div ref="tableTop"></div>
        <div class="af-table-frame">
          <div class="table-responsive" style="overflow: visible">
            <table
              v-fit-columns="[...hiddenColumns].join()"
              data-fit-one-line
              class="table table-sm table-hover mb-0 af-table log-table af-log-table"
            >
              <thead>
                <tr>
                  <template v-for="col in visibleColumns" :key="col.key">
                    <th
                      v-bind="headOf(col)"
                      :data-fit-keep="col.keep ?? null"
                      :style="{ userSelect: 'none', whiteSpace: 'nowrap' }"
                    >
                      {{ col.label }}
                      <AppColumnIcons :dir="sortKey === col.key ? sortDir : 0" :filtered="isColumnFiltered(col)" />
                    </th>
                  </template>
                  <th class="af-fit-spacer"></th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="!shown.rows.length">
                  <td :colspan="visibleColumns.length + 1" class="text-center text-muted py-4">
                    {{ filter || anyFiltered ? t('common.noFilterMatch') : t('common.noData') }}
                  </td>
                </tr>
                <template v-for="row in shown.rows" :key="row.key">
                  <tr class="log-row">
                    <td v-if="!hiddenColumns.has('time')" class="font-monospace">
                      {{ orEmpty(entryTime(row, logZone)) }}
                    </td>
                    <td v-if="!hiddenColumns.has('level')">
                      <span
                        v-if="row.level"
                        class="badge rounded-pill fw-semibold af-pill"
                        :class="levelColour(row.level)"
                        ><span class="af-pill-label">{{ levelText(row.level) }}</span></span
                      >
                      <template v-else>{{ EMPTY_CELL }}</template>
                    </td>
                    <!-- whole, on as many lines as it takes ; the request it belongs to after it, the first
                           part of its id (whole on hover) : searched, it gives all of its lines -->
                    <td v-if="!hiddenColumns.has('message')" class="log-message">
                      {{ row.message
                      }}<span
                        v-if="row.requestId"
                        class="ms-2 small text-muted font-monospace log-request"
                        :title="`${t('logs.request')} ${row.requestId}`"
                        >{{ shortRequest(row.requestId) }}</span
                      >
                    </td>
                    <td class="af-fit-spacer"></td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </div>
        <!-- newer lines wait while older ones are read : up to them -->
        <AppFollowButton :show="!!waiting" new-lines icon="arrow-up" @click="toNewest" />
      </template>
    </template>
    <!-- the pager : the rows shown, the page size and boxes, under the card as every table's -->
    <template #footer>
      <AppSkeleton v-if="!firstRead && keptPager" shape="pager" :pager="keptPager" />
      <div v-else class="af-table-pager">
        <span class="af-table-count">{{ pageRange }}</span>
        <BsPagination
          :key="pagerVersion"
          :dataList="rows"
          :perPage="firstSize"
          :buttonsShown="7"
          name="server-log"
          @change="onPage"
        />
      </div>
    </template>
  </AppInsight>
</template>
<style scoped>
/* the shared look of the tables (styles/tables.scss) ; a message is never cut : it wraps onto as
   many lines as it takes, the other cells beside its first one */
.log-row td {
  vertical-align: baseline;
}
.log-table .log-row td.log-message {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
<route lang="yaml">
meta:
  layout: standard
</route>
