<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Overview > Jobs : the jobs of a period, today */
/*  first : a card for each thing followed : the runs scheduled   */
/*  for the rest of today, the jobs running, paused or waiting for approval now,     */
/*  those that succeeded and that failed. Each card opens its tab */
/*  under them, with as many of its rows as the window holds.     */
/*  (Every job, of any day : the Jobs section.)                   */
/*                                                                */
/******************************************************************/
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { UNITS } from '@/lib/columnFilter';
import { durationSeconds, formatDuration } from '@/lib/jobTime';
import { jobTypeText, launchedByText } from '@/lib/jobTypes';
import { TODAY_TABS, firstTodayTab } from '@/config/settingsTabs';
import { rememberListRows } from '@/lib/listSkeleton';
import { cellText, textsMatch } from '@/lib/recordSearch';
import { typicalHeight } from '@/lib/tableFit';
import { mayOpen } from '@/lib/routePermission';
import { usePeriod } from '@/composables/usePeriod';
import { useRouteTab } from '@/composables/useRouteTab';
import { useToday } from '@/composables/useToday';
import { useAppStore } from '@/stores/app';

const { t, locale } = useI18n();
const store = useAppStore();
const { periodKey, period, keptDays } = usePeriod('jobs');
const { authenticated, summary, now, scheduled, tiles, ready, shownPeriod, load } = useToday({
  failedText: () => t('todayPage.failedLoad'),
  period,
});

// ─── what it shows ────────────────────────────────────────────────────────────

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
// a page is a link only for who may open it
const linkTo = (path) => (mayOpen(path, store.profile?.options) ? path : null);

/**
 * A column of dates, sorted by the moment and not by its text.
 *
 * Args:
 *   key (string): the row's field.
 *   label (string): its header.
 *
 * Returns:
 *   object: the column.
 */
const timeColumn = (key, label) => ({
  key,
  label,
  keep: true,
  value: (row) => row[key] && Time.format(row[key]),
  sortValue: (row) => Date.parse(row[key]) || 0,
});
const scheduleColumns = computed(() => [
  { key: 'form', label: t('summaryPage.form') },
  { key: 'name', label: t('settings.schedules.label') },
  timeColumn('next_run', t('settings.schedules.nextRunColumn')),
]);
// the jobs, in the order of the Jobs page's columns, less the status : the tab says it ; an end only
// for those that ended, a duration for those that ran
const jobColumns = (status) =>
  [
    { key: 'id', label: t('jobs.id'), keep: true, class: 'text-end' },
    { key: 'form', label: t('summaryPage.form') },
    { key: 'job_type', label: t('jobs.jobType'), keep: true, value: (j) => jobTypeText(t, j) },
    timeColumn('start', t('jobs.startTime')),
    ['success', 'failed'].includes(status) && timeColumn('end', t('jobs.endTime')),
    status !== 'approve' && {
      key: 'duration',
      label: t('jobs.duration'),
      keep: true,
      class: 'text-end',
      value: (j) => formatDuration(durationSeconds(j, now.value)),
      sortValue: (j) => durationSeconds(j, now.value) ?? -1,
      unit: UNITS.minutes,
    },
    { key: 'user', label: t('jobs.launchedBy'), value: launchedByText },
  ].filter(Boolean);

// ─── the search : the tables' rows that have the text typed ──────────────────────
const filter = ref('');
const query = computed(() => filter.value.trim());
/**
 * A table's rows that have the text typed in one of their cells.
 *
 * Args:
 *   rows (object[]): the rows.
 *   columns (object[]): the table's columns.
 *
 * Returns:
 *   object[]: those kept.
 */
const matching = (rows, columns) =>
  query.value
    ? rows.filter((row) =>
        textsMatch(
          query.value,
          columns.map((c) => cellText(c, row)),
        ),
      )
    : rows;
// ─── the tabs : a card and a table each ───────────────────────────────────────
const tabs = computed(() => {
  // each counts all of its own, of which the last ones are read
  const table = (key) =>
    key === 'scheduled'
      ? {
          rowKey: 'key',
          rows: scheduled.value,
          columns: scheduleColumns.value,
          to: (s) => `/jobs/scheduled/${s.id}`,
        }
      : {
          rowKey: 'id',
          rows: summary.value.jobs[key],
          columns: jobColumns(key),
          to: (j) => linkTo(`/jobs/${j.id}`),
        };
  return tiles.value.map((x) => {
    // (none of a period that is over)
    if (x.disabled) return { ...x, rows: [], count: null };
    const own = table(x.key);
    const rows = matching(own.rows, own.columns);
    // while the page searches, its tab counts those that have the text
    return {
      ...x,
      ...own,
      empty: t(`todayPage.${x.dayLabel && shownPeriod.value.key !== 'today' ? 'emptyPeriod' : 'empty'}.${x.key}`),
      rows,
      count: query.value ? rows.length : x.total,
    };
  });
});
const { activeTab } = useRouteTab('', (key) => TODAY_TABS.some((x) => x.key === key));
// none in the address : the first that had something as the page opened, kept while it is read again
const opened = ref('');
watch(ready, (is) => is && (opened.value = firstTodayTab(tabs.value)), { flush: 'sync' });
// (one disabled, the address's or the first of today : the first of those there are)
const tab = computed(() => {
  const open = tabs.value.filter((x) => !x.disabled);
  return open.find((x) => x.key === (activeTab.value || opened.value)) || open[0];
});
// ─── the open table's rows : as many as fit down to the window's bottom ─────────────────────
const fit = ref(10);
const tables = ref(null);
/** Measures how many rows fit : from the first one's top to the page's bottom, one at least. */
function measure() {
  const card = tables.value?.querySelector('.card');
  const frame = card?.querySelector('.af-table-frame');
  const body = frame?.querySelector('tbody');
  // (the line saying there is none is no row to measure)
  if (!body || !tab.value.rows.length) return;
  const height = typicalHeight([...body.rows].slice(0, 5).map((r) => r.getBoundingClientRect().height));
  if (!height) return;
  // a table wider than its card : its scrollbar's height is not the rows'
  const under = card.clientTop + frame.offsetHeight - frame.clientHeight;
  const room = tables.value.getBoundingClientRect().bottom - under - body.getBoundingClientRect().top;
  fit.value = Math.max(1, Math.floor((room + 0.5) / height));
}
// the window or the search changes the room there is ; a table just drawn has rows of
// several lines until its columns have their width
let observer = null;
watch(
  [tables, () => tab.value?.key],
  ([el]) => {
    observer?.disconnect();
    if (!el || typeof ResizeObserver === 'undefined') return;
    observer = new ResizeObserver(measure);
    observer.observe(el);
    const table = el.querySelector('table');
    if (table) observer.observe(table);
  },
  { flush: 'post' },
);
onBeforeUnmount(() => observer?.disconnect());
watch([summary, query, () => tab.value?.key], measure, { flush: 'post' });
// opened by its card : its tab in sight, in a window too small for all of them. The one the page
// opens on by itself : in sight along the tabs only, the page stays at its top
watch(
  () => tab.value?.key,
  () => {
    const link = tables.value?.querySelector('.nav-link.active');
    if (!link) return;
    if (activeTab.value) {
      link.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    const strip = link.closest('.nav-tabs');
    const past = link.getBoundingClientRect().right - strip.getBoundingClientRect().right;
    if (past > 0) strip.scrollLeft += past;
  },
  { flush: 'post' },
);
// its grey copy the next time (AppSkeleton 'today') : the rows that fit as now, the search aside
watch(
  () => ready.value && shownPeriod.value.key === 'today' && !query.value && fit.value,
  (rows) => rows && rememberListRows('today/fit', rows, rows),
);
</script>

<template>
  <AppSettingsPage fill>
    <AppSettings
      v-if="authenticated"
      icon="history"
      :title="t('nav.jobs')"
      :description="t('todayPage.description')"
      bare
    >
      <!-- the period, the search and Refresh -->
      <template #headerActions>
        <AppPeriodSelect v-model="periodKey" :kept="keptDays" />
        <BsSearch v-model="filter" />
      </template>
      <template #actions>
        <AppRefreshButton :action="() => load(true)" :label="t('health.refresh')" />
      </template>
      <AppSkeleton v-if="!ready" shape="today" />
      <div v-else class="af-today">
        <!-- each opens its tab, as a click on the tab does -->
        <AppTodayTiles :tiles="tiles" :active="tab.key" />
        <div ref="tables" class="af-today-tables">
          <ul class="nav nav-tabs mb-0">
            <li v-for="x in tabs" :key="x.key" class="nav-item">
              <a
                class="nav-link"
                :class="{ active: x.key === tab.key, disabled: x.disabled }"
                :aria-disabled="x.disabled"
                href="#"
                @click.prevent="activeTab = x.key"
              >
                <FaIcon :icon="x.icon" class="me-1" />
                {{ x.label }}
                <span class="badge af-tab-count ms-1">{{ x.disabled ? '–' : number(x.count) }}</span>
              </a>
            </li>
          </ul>
          <div class="card tab-card-flush-card" :class="{ 'af-today-rows': tab.rows.length }">
            <div class="card-body">
              <AppLinkedTable
                :key="tab.key"
                :max="fit"
                :rowKey="tab.rowKey"
                :columns="tab.columns"
                :rows="tab.rows"
                :to="tab.to"
                :empty="query ? t('search.noResults', { query }) : tab.empty"
              />
            </div>
          </div>
        </div>
      </div>
    </AppSettings>
  </AppSettingsPage>
</template>
