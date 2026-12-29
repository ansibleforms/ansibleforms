<script setup>
import axios from 'axios';
import { ref, onUnmounted, computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { toast } from 'vue-sonner';
import { useColumnMenus } from '@/composables/useColumnMenus';
import { useHiddenColumns } from '@/composables/useHiddenColumns';
import { useInsight } from '@/composables/useInsight';
import Helpers from '@/lib/Helpers';
import { isFiltered, noFilter } from '@/lib/columnFilter';
import { dayName } from '@/lib/period';
import { useAppStore } from '@/stores/app';
import Time from '@/lib/Time';
import { rememberListRows, pagedRows } from '@/lib/listSkeleton';
import { tableSkeleton, pagerSkeleton } from '@/lib/pageSkeleton';
import { LEVELS, shortRequest } from '@/lib/serverLog';
import { EMPTY_CELL, PILL, orEmpty } from '@/lib/tableCells';
import { startPageSize, PAGE_SIZES } from '@/lib/tableFit';

const { t, te, locale } = useI18n();
const route = useRoute();
const store = useAppStore();
// the pager as it was when the page was last left, drawn grey until the first read
const keptPager = pagerSkeleton(route.path);

// what the last read answered (GET /api/v2/log/entries) : the page's entries, how many there are on all
// of them, the levels there are and where the list ends
const rows = ref([]);
const total = ref(0);
const offset = ref(0);
const levels = ref([]);
const until = ref('');
const isLoading = ref(false);
// the log read once (or its read failed) : until then the table's rows as grey placeholders
const firstRead = ref(false);
const filter = ref('');
// the search, once the typing pauses
const searched = ref('');
let searchTimer = null;
watch(filter, (text) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => (searched.value = text.trim()), text ? 300 : 0);
});

// ─── the figures and the chart ────────────────────────────────────────────────
// Those of the period picked, all of its entries (AppInsight, as the Insights pages) ; a day clicked
// in the chart shows its own, and its lines in the table. A day is the server's : its log files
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
// The entries of the period, followed as they are written when today is one of its days ; or of the
// days of the Time column's menu, a first and a last, in its place ; or of the day clicked in the chart,
// in the place of both. Past days are read once, as they were left.
const days = ref(noFilter('date'));
watch(days, (value) => isFiltered(value) && (day.value = null));
watch(day, (value) => value && (days.value = noFilter('date')));
watch(period, () => (days.value = noFilter('date')));
// ─── the table ────────────────────────────────────────────────────────────────
// Each header opens its column's menu, as every table's (composables/useColumnMenus.js). The server
// searches, sorts, filters and pages, over every day kept ; a message is found with the search.
const levelFilter = ref(noFilter('values'));
const columns = computed(() => [
  {
    key: 'time',
    label: t('audit.time'),
    keep: '',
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
    menu: {
      kind: 'values',
      filtered: isFiltered(levelFilter.value),
      filter: levelFilter.value,
      values: levels.value.map((level) => ({ value: level, label: levelText(level), pill: levelColour(level) })),
      onFilter: (value) => (levelFilter.value = value),
    },
  },
  { key: 'message', label: t('logs.message') },
]);

/**
 * A level in the page's language ; one that is not known, as it is written (other : all of those).
 *
 * Args:
 *   level (string): the level.
 *
 * Returns:
 *   string: its name.
 */
function levelText(level) {
  if (level === 'other') return t('logs.others');
  return level && te(`logs.levels.${level}`) ? t(`logs.levels.${level}`) : level;
}
// its pill's colour, in the table and in its column's menu
const levelColour = (level) => LEVELS[level] || PILL.grey;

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

const {
  sortKey,
  sortDir,
  menu: columnMenu,
  headOf,
  isColumnFiltered,
  anyFiltered,
} = useColumnMenus({ columns: () => visibleColumns.value, rows: () => [], textOf: () => '' });

/**
 * What the table asks : the days, the search with what only the page knows (the levels' names, the
 * clock and the date format the times are shown in), the levels left out and the order. The same for
 * a page and for the export.
 *
 * Returns:
 *   object: the request's parameters, those that are set.
 */
function question() {
  const names = Object.keys(LEVELS);
  const holding = (text) => names.filter((level) => levelText(level).toLowerCase().includes(text.toLowerCase()));
  const { from, to, hour } = daysAsked.value;
  const asked = { from, to, hour };
  const text = Time.withoutClock(searched.value);
  if (text)
    Object.assign(asked, {
      search: text,
      levels: holding(text).join(','),
      timezone: Time.zone(),
      dateFormat: Time.datePattern(),
    });
  if (!hiddenColumns.value.has('level') && isFiltered(levelFilter.value)) {
    const { hidden, text: name } = levelFilter.value;
    const without = [...names, 'other'].filter(
      (level) => hidden.has(level) || !levelText(level).toLowerCase().includes(name.trim().toLowerCase()),
    );
    asked.hidden = without.join(',');
  }
  if (sortKey.value) Object.assign(asked, { sort: sortKey.value, dir: sortDir.value === 1 ? 'asc' : 'desc' });
  return Object.fromEntries(Object.entries(asked).filter(([, value]) => value !== undefined && value !== ''));
}

// ─── the page shown ───────────────────────────────────────────────────────────
const firstSize = startPageSize('server-log', pagedRows(Infinity), PAGE_SIZES);
const page = ref(1);
const pageSize = ref(firstSize);
// the pager is fed the rows' numbers in place of the rows (as the user log's) : it pages the same
const indexes = computed(() => Array.from({ length: total.value }, (_, i) => i));

/**
 * The pager moved, or its size changed.
 *
 * Args:
 *   list (number[]): the rows' numbers.
 *   state (object): { page, pageSize }.
 */
function onPage(list, state) {
  if (!state || (state.page === page.value && state.pageSize === pageSize.value)) return;
  page.value = state.page;
  pageSize.value = state.pageSize;
  load(true);
}
// the rows shown, for the footer : 1-20 of 1000
const pageRange = computed(() => {
  const count = rows.value.length;
  return t('dataTable.rangeOf', {
    from: count ? offset.value + 1 : 0,
    to: count ? offset.value + count : 0,
    total: total.value,
  });
});

// ─── following the log ────────────────────────────────────────────────────────
// The page is read again every 2 seconds : the log's new lines come at the top of the table. While
// older ones are read (another page, the table's top scrolled away) they wait : the list is asked as
// far as it went (until), so no row moves under the reader, the server says whether there are newer
// ones, and AppFollowButton says so and brings them. A failing read does not
// stop it : it is said once, then tried again later and later (doubling up to 30 seconds), and the
// reading goes on at its pace as soon as one answers ; Refresh tries at once.
const POLL_MS = 2000;
const MAX_BACKOFF_MS = 30000;
// the head of the table in view (watched below)
const topShown = ref(true);
const reading = computed(() => page.value > 1 || !topShown.value);
// newer lines wait
const waiting = ref(false);
// back at the top : what waited comes
watch(reading, (now) => {
  if (!now && waiting.value) load(true);
});

/**
 * Back to the newest lines, those that waited with them : AppFollowButton's click.
 */
function toNewest() {
  page.value = 1;
  until.value = '';
  load(true);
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
 * Reads the page shown, then plans the next read while today is among its days.
 *
 * Args:
 *   force (boolean): Refresh, the first read, another page or question : read now, even while the
 *     tab is hidden or an older read is still under way (its answer is then dropped).
 */
async function load(force = false) {
  if (isLoading.value && !force) return;
  // a hidden tab reads nothing : the next visible poll catches up
  if (!force && document.hidden) return schedulePoll();
  const mine = ++readCount;
  stopPolling();
  isLoading.value = true;
  try {
    // step 1 : the page ; while older lines are read, of the list as it was
    const params = { ...question(), limit: pageSize.value, offset: (page.value - 1) * pageSize.value };
    if (until.value && reading.value) params.until = until.value;
    const { data } = await axios.get('/api/v2/log/entries', { params });
    // another page or question was asked while it was read : its answer is not theirs
    if (mine !== readCount) return;
    // step 2 : its rows ; the page is the last one when the list became shorter
    rows.value = data.records || [];
    total.value = data.total || 0;
    levels.value = data.levels || [];
    offset.value = data.offset || 0;
    page.value = Math.floor(offset.value / pageSize.value) + 1;
    until.value = data.until || '';
    waiting.value = data.newer > 0;
    // how many, for the grey rows the next time it loads (lib/listSkeleton.js)
    rememberListRows('server-log', rows.value.length);
    failures = 0;
  } catch (err) {
    if (mine !== readCount) return;
    // said once per run of failures (not every few seconds), then tried again later
    if (!stopped && (failures === 0 || force)) toast.error(Helpers.parseAxiosResponseError(err));
    failures++;
  } finally {
    // released by the latest read
    if (mine === readCount) {
      isLoading.value = false;
      firstRead.value = true;
    }
  }
  // past days are read once ; today goes on being read
  if (mine === readCount && live.value) schedulePoll();
}

// another question : the first page of what is asked now takes the place of the one shown as it comes
// (the table stays, its menu open), and what waited is not its own
watch(
  () => JSON.stringify(question()),
  () => {
    page.value = 1;
    until.value = '';
    waiting.value = false;
    if (authenticated.value) load(true);
  },
);

/**
 * Saves every entry the search and the filters keep, in the order shown, as a CSV file : all of
 * them, not only the page shown, so the server writes it.
 */
async function exportCsv() {
  try {
    await Helpers.downloadFile(`/api/v2/log/entries/download?${new URLSearchParams(question())}`);
  } catch (err) {
    // the server's reason (downloadFile decodes its error body), else a translated fallback
    toast.error(Helpers.parseAxiosResponseError(err, t('common.downloadFailed')));
  }
}
// what the user may read is known : the first lines
watch(authenticated, () => load(true));
// Refresh : the figures and the lines, the newest ones too
const refresh = () => {
  until.value = '';
  return Promise.all([insight.load(), load(true)]);
};
// the figures follow the log too, at a slower pace
const FIGURES_MS = 60000;
const figuresTimer = setInterval(() => authenticated.value && !document.hidden && insight.load(true), FIGURES_MS);
onUnmounted(() => {
  clearInterval(figuresTimer);
  clearTimeout(searchTimer);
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
                      v-bind="col.menu ? headOf(col) : {}"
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
                <tr v-if="!rows.length">
                  <td :colspan="visibleColumns.length + 1" class="text-center text-muted py-4">
                    {{ searched || anyFiltered ? t('common.noFilterMatch') : t('common.noData') }}
                  </td>
                </tr>
                <template v-for="row in rows" :key="row.id">
                  <tr class="log-row">
                    <td v-if="!hiddenColumns.has('time')" class="font-monospace">
                      {{ orEmpty(Time.format(row.time)) }}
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
                        v-if="row.request"
                        class="ms-2 small text-muted font-monospace log-request"
                        :title="`${t('logs.request')} ${row.request}`"
                        >{{ shortRequest(row.request) }}</span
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
        <AppFollowButton :show="waiting" new-lines icon="arrow-up" @click="toNewest" />
      </template>
    </template>
    <!-- the pager : the rows shown, the page size and boxes, under the card as every table's -->
    <template #footer>
      <AppSkeleton v-if="!firstRead && keptPager" shape="pager" :pager="keptPager" />
      <div v-else class="af-table-pager">
        <span class="af-table-count">{{ pageRange }}</span>
        <BsPagination
          :dataList="indexes"
          :perPage="firstSize"
          :currentPage="page"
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
