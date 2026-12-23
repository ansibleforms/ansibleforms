<script setup>
/******************************************************************/
/*                                                                */
/*  Settings > Overview > Summary : the instance at a glance.     */
/*  What needs attention (only when something does), four numbers */
/*  of today, then in tabs the forms run most, the runs           */
/*  scheduled for the rest of today (first while there are        */
/*  some), the forms that fail most, the slowest ones and the     */
/*  users who ran the most, as many as the window holds. Each     */
/*  leads to its own page. Read again when a job, a runner or a   */
/*  repository changes, and every half a minute while the page    */
/*  is seen.                                                      */
/*                                                                */
/******************************************************************/
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { toast } from 'vue-sonner';
import axios from 'axios';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';
import Time from '@/lib/Time';
import { formatDuration } from '@/lib/jobTime';
import { SUMMARY_TABS, summaryTabs } from '@/config/settingsTabs';
import { jobsPath } from '@/lib/jobsPath';
import { rememberListRows, rememberListTotal } from '@/lib/listSkeleton';
import { cellText, textsMatch } from '@/lib/recordSearch';
import { typicalHeight } from '@/lib/tableFit';
import { checkLabel, checksToSay, checkValue } from '@/lib/healthChecks';
import { remembered } from '@/lib/menuMemory';
import { mayOpen } from '@/lib/routePermission';
import { useRouteTab } from '@/composables/useRouteTab';
import { useLiveEvent } from '@/composables/useLiveEvent';
import { useAppStore } from '@/stores/app';

const { t, locale } = useI18n();
const router = useRouter();
const store = useAppStore();

const authenticated = ref(false);
const summary = ref(null);
// when it was last read : the runs ahead are those after it
const now = ref(new Date());

// ─── reading ──────────────────────────────────────────────────────────────────

// again after this long ; sooner while a runner's first answer is awaited
const READ_MS = 30000;
const CHECKING_MS = 2000;
let timer = null;
let gone = false;
// a failure is said once, not at each reading until the server answers again ; Refresh always says it
let failed = false;
// each reading its number : only the last one asked for is shown
let asked = 0;
// when the last one was asked for
let readAt = 0;
/**
 * Reads the summary, and again after a while. Nothing is read while the page is in a hidden tab.
 *
 * Args:
 *   refresh (boolean): asked with the Refresh button : a failure is said again.
 */
async function load(refresh = false) {
  clearTimeout(timer);
  const mine = ++asked;
  if (!document.hidden) {
    readAt = Date.now();
    // the schedules and the checks beside it : not waited for
    loadSchedules(refresh);
    loadChecks(refresh);
    try {
      // today as the user's clock has it
      const since = new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
      const res = await axios.get('/api/v2/system/summary', { params: { since } });
      if (mine !== asked || gone) return;
      summary.value = res.data.result ?? res.data;
      now.value = new Date();
      failed = false;
    } catch (err) {
      if (mine !== asked || gone) return;
      if (refresh || !failed) toast.error(Helpers.parseAxiosResponseError(err, t('summaryPage.failedLoad')));
      failed = true;
    }
  }
  if (gone || mine !== asked) return;
  timer = setTimeout(() => load(), summary.value?.runners?.checking ? CHECKING_MS : READ_MS);
}
// ─── the runs scheduled for the rest of today : one line each, an hourly schedule's every hour ────
// null : not read yet, or the schedules are not theirs to see (no tab then)
const runsAhead = ref(null);
const seesSchedules = computed(() => mayOpen('/jobs/scheduled', store.profile?.options));
let runsAheadAt = 0;
/**
 * Reads the runs ahead, at most every half a minute : they change less than the jobs do.
 *
 * Args:
 *   now (boolean): now, however recent the last reading.
 */
async function loadSchedules(now = false) {
  if (!seesSchedules.value) return;
  if (!now && Date.now() - runsAheadAt < READ_MS - 1000) return;
  runsAheadAt = Date.now();
  try {
    const until = new Date(new Date().setHours(24, 0, 0, 0)).toISOString();
    const res = await axios.get('/api/v2/schedule/upcoming', { params: { until } });
    // the same schedule on several lines
    if (!gone) runsAhead.value = (res.data?.records || []).map((run) => ({ ...run, key: `${run.id}/${run.next_run}` }));
  } catch {
    // the summary says it when the server does not answer
    if (!gone) runsAhead.value ||= [];
  }
}
// one started since the last reading is no longer ahead
const scheduledToday = computed(() => (runsAhead.value || []).filter((run) => Date.parse(run.next_run) > now.value));

// ─── the Status page's checks ─────────────────────────────────────────────────
// they ask other systems (the secret stores, the directories) : read as the page opens, with Refresh,
// and this long after ; those of the last time meanwhile
const CHECKS_MS = 5 * 60000;
const checks = remembered('healthChecks');
let checksAt = 0;
/**
 * Reads the checks, when it is time to.
 *
 * Args:
 *   now (boolean): now, however recent the last reading.
 */
async function loadChecks(now = false) {
  if (!now && Date.now() - checksAt < CHECKS_MS) return;
  checksAt = Date.now();
  try {
    const { data } = await axios.get('/api/v2/health');
    const read = (data.result ?? data).checks || [];
    checks.value = read.filter((c) => c.status !== 'ok').map(({ key, status, value }) => ({ key, status, value }));
  } catch {
    // the last ones stay ; the Status page says why
  }
}

onMounted(async () => {
  authenticated.value = !!(await Profile.load());
  if (!authenticated.value || gone) return;
  await load();
});
onBeforeUnmount(() => {
  gone = true;
  clearTimeout(timer);
  clearTimeout(soon);
});
// told of a change : read again, once for those told together ; while the first reading is awaited,
// that one will do
let soon = null;
function changed() {
  if (!summary.value || soon) return;
  soon = setTimeout(() => {
    soon = null;
    load();
  }, 200);
}
// the live connection (re)opened : a change may have been missed, unless it was read just now (it opens
// with the page)
const JUST_READ_MS = 5000;
const reopened = () => Date.now() - readAt > JUST_READ_MS && changed();
useLiveEvent('jobs', changed, reopened);
useLiveEvent('runners', changed, reopened);
useLiveEvent('repositories', changed, reopened);

// ─── what it shows ────────────────────────────────────────────────────────────

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
// a page is a link only for who may open it
const linkTo = (path) => (mayOpen(path, store.profile?.options) ? path : null);

// (the jobs waiting for approval have their own number, under it)
const attention = computed(() => {
  const { today, runners, repositories, disk } = summary.value;
  const names = (list) => list.map((r) => r.name).join(', ');
  const { errors, warnings } = checksToSay(checks.value, summary.value);
  return [
    today.warning && {
      key: 'warnings',
      text: t('summaryPage.warnings'),
      detail: number(today.warning),
      to: jobsPath('warning'),
    },
    runners?.pending.length && {
      key: 'pending',
      text: t('summaryPage.runnersPending'),
      detail: names(runners.pending),
      to: '/settings/topology',
    },
    runners?.down.length && {
      key: 'down',
      text: t('summaryPage.notConnected'),
      detail: names(runners.down),
      to: '/settings/topology',
    },
    repositories?.pull.length && {
      key: 'pull',
      // the header's bell says these two as well
      text: t('nav.reposPullFailed', repositories.pull.length),
      detail: names(repositories.pull),
      to: '/settings/repositories',
    },
    repositories?.push.length && {
      key: 'push',
      text: t('nav.reposPushFailed', repositories.push.length),
      detail: names(repositories.push),
      to: '/settings/repositories',
    },
    disk?.high && {
      key: 'disk',
      text: t('summaryPage.diskFull'),
      detail: `${number(Math.round(disk.usedPercent))} %`,
      to: '/settings/resources',
    },
    // the other checks of the Status page : a line for each problem, one for all the warnings
    ...errors.map((c) => ({
      key: `check-${c.key}`,
      text: checkLabel(t, c.key),
      detail: checkValue(c.value),
      to: '/settings/status',
    })),
    warnings.length && {
      key: 'checks',
      text: t('summaryPage.checksWarning'),
      detail: warnings.map((c) => checkLabel(t, c.key)).join(', '),
      to: '/settings/status',
    },
  ]
    .filter(Boolean)
    .map((item) => ({ ...item, to: linkTo(item.to) }));
});

/**
 * The notice clicked : opens the page of the line clicked ; beside the lines, the first one's.
 *
 * Args:
 *   item (object|null): the line.
 */
function openAttention(item) {
  const to = item ? item.to : shown.value.attention.find((x) => x.to)?.to;
  if (to) router.push(to);
}

const tiles = computed(() => {
  const { today } = summary.value;
  return [
    { status: 'running', icon: 'play', label: t('summaryPage.running'), n: today.running },
    { status: 'approve', icon: 'hourglass-half', label: t('jobs.menu.approve'), n: today.approve },
    { status: 'success', icon: 'check', label: t('summaryPage.succeeded'), n: today.success },
    { status: 'failed', icon: 'xmark', label: t('summaryPage.failed'), n: today.failed },
  ].map((tile) => ({ ...tile, to: linkTo(jobsPath(tile.status)) }));
});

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
/**
 * A column of numbers, on the right.
 *
 * Args:
 *   key (string): the row's field.
 *   label (string): its header.
 *   format (Function): how a number is written (a count's way by default).
 *
 * Returns:
 *   object: the column.
 */
const countColumn = (key, label, format = number) => ({
  key,
  label,
  keep: true,
  class: 'text-end',
  value: (row) => format(row[key]),
});
const scheduleColumns = computed(() => [
  { key: 'form', label: t('summaryPage.form') },
  { key: 'name', label: t('settings.schedules.label') },
  timeColumn('next_run', t('settings.schedules.nextRunColumn')),
]);
const formColumns = computed(() => [
  { key: 'form', label: t('summaryPage.form') },
  countColumn('runs', t('summaryPage.runs')),
  countColumn('failed', t('summaryPage.failedRuns')),
  { key: 'lastJob', label: t('summaryPage.lastJob'), keep: true, class: 'text-end', value: (f) => `#${f.lastJob}` },
  timeColumn('lastEnd', t('jobs.endTime')),
]);
const failingColumns = computed(() => [
  { key: 'form', label: t('summaryPage.form') },
  countColumn('runs', t('summaryPage.runs')),
  countColumn('failed', t('summaryPage.failedRuns')),
  {
    key: 'rate',
    label: t('summaryPage.failureRate'),
    keep: true,
    class: 'text-end',
    value: (f) => new Intl.NumberFormat(locale.value, { style: 'percent' }).format(f.failed / f.runs),
    sortValue: (f) => f.failed / f.runs,
  },
  timeColumn('lastFailed', t('summaryPage.lastFailure')),
]);
const slowColumns = computed(() => [
  { key: 'form', label: t('summaryPage.form') },
  countColumn('runs', t('summaryPage.goodRuns')),
  countColumn('average', t('summaryPage.average'), formatDuration),
  countColumn('longest', t('summaryPage.longest'), formatDuration),
  timeColumn('lastEnd', t('settings.fields.lastRunColumn')),
]);
const userColumns = computed(() => [
  { key: 'user', label: t('settings.fields.username') },
  { key: 'description', label: t('settings.fields.description') },
  countColumn('runs', t('summaryPage.runs')),
  countColumn('failed', t('summaryPage.failedRuns')),
  timeColumn('lastEnd', t('settings.fields.lastRunColumn')),
]);
/**
 * A user's own page.
 *
 * Args:
 *   u (object): the user, { user, type, id, known }.
 *
 * Returns:
 *   string|null: its address, null for one without an account here (or not theirs to open).
 */
const userPath = (u) =>
  u.known ? linkTo(u.id ? `/settings/users/${u.id}` : `/settings/users/${u.type}/${encodeURIComponent(u.user)}`) : null;

// ─── the search : the lines, the numbers and the tables' rows that have the text typed ─────────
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
// ─── the tabs : a table each ──────────────────────────────────────────────────
const tabs = computed(() => {
  const { topForms, failingForms, slowForms, topUsers } = summary.value || {};
  // a table of forms : each line leads to one of the form's jobs
  const forms = (job) => ({ rowKey: 'form', to: (f) => linkTo(`/jobs/${f[job]}`) });
  const tables = {
    forms: { ...forms('lastJob'), rows: topForms, columns: formColumns.value, empty: t('summaryPage.noForms') },
    scheduled: runsAhead.value && {
      rowKey: 'key',
      rows: scheduledToday.value,
      columns: scheduleColumns.value,
      to: (s) => `/jobs/scheduled/${s.id}`,
      empty: t('summaryPage.noScheduled'),
    },
    failing: {
      ...forms('lastFailedJob'),
      rows: failingForms,
      columns: failingColumns.value,
      empty: t('summaryPage.noFailing'),
    },
    slowest: { ...forms('longestJob'), rows: slowForms, columns: slowColumns.value, empty: t('summaryPage.noSlow') },
    users: {
      rowKey: 'key',
      // the same name may sign in here and from a directory
      rows: topUsers?.map((u) => ({ ...u, key: `${u.type}/${u.user}` })),
      columns: userColumns.value,
      to: userPath,
      empty: t('summaryPage.noUsers'),
    },
  };
  // each tab counts its rows ; while the page searches, those that have the text
  return summaryTabs(scheduledToday.value.length)
    .filter((x) => tables[x.key])
    .map((x) => {
      const table = tables[x.key];
      const rows = matching(table.rows || [], table.columns);
      return { ...x, ...table, label: t(x.label), rows, count: rows.length };
    });
});
// none in the address : the first one, whichever it is now
const { activeTab } = useRouteTab('', (key) => SUMMARY_TABS.some((x) => x.key === key));
const tab = computed(() => tabs.value.find((x) => x.key === activeTab.value) || tabs.value[0]);
const shown = computed(() => ({
  attention: attention.value.filter((item) => textsMatch(query.value, [item.text, item.detail])),
  tiles: tiles.value.filter((tile) => textsMatch(query.value, [tile.label])),
}));

// ─── the open table's rows : as many as fit its card, which ends at the window's bottom ────────
const fit = ref(10);
const tables = ref(null);
/** Measures how many rows fit : from the first one's top to the card's bottom, one at least. */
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
  const room = card.getBoundingClientRect().bottom - under - body.getBoundingClientRect().top;
  fit.value = Math.max(1, Math.floor((room + 0.5) / height));
}
// the window, the notice or the search changes the cards' height
let observer = null;
watch(
  tables,
  (el) => {
    observer?.disconnect();
    if (!el || typeof ResizeObserver === 'undefined') return;
    observer = new ResizeObserver(measure);
    observer.observe(el);
  },
  { flush: 'post' },
);
onBeforeUnmount(() => observer?.disconnect());
watch([summary, query, () => tab.value.key], measure, { flush: 'post' });
// its grey copy the next time (AppSkeleton 'summary') : the notice's lines, the rows that fit and each
// tab's count as now, the search aside
watch(
  () => summary.value && !query.value && [attention.value.length, fit.value, ...tabs.value.map((x) => x.count)],
  (now) => {
    if (!now) return;
    rememberListRows('summary/attention', now[0], now[0]);
    rememberListRows('summary/fit', fit.value);
    for (const x of tabs.value) rememberListTotal(`summary/${x.key}`, x.count);
  },
);
</script>

<template>
  <AppSettingsPage fill>
    <AppSettings
      v-if="authenticated"
      icon="clipboard-list"
      :title="t('summaryPage.title')"
      :description="t('summaryPage.description')"
      bare
    >
      <!-- the search and Refresh, as on the Resources page -->
      <template #headerActions>
        <BsSearch v-model="filter" />
      </template>
      <template #actions>
        <AppRefreshButton :action="() => load(true)" :label="t('health.refresh')" />
      </template>
      <!-- the schedules' tab is among the first : drawn once they are read too, so none moves -->
      <AppSkeleton v-if="!summary || (seesSchedules && !runsAhead)" shape="summary" />
      <div v-else class="af-summary">
        <!-- only when something does -->
        <AppNotice
          v-if="shown.attention.length"
          icon="triangle-exclamation"
          :title="t('summaryPage.attention')"
          :items="shown.attention"
          :clickable="shown.attention.some((item) => item.to)"
          @open="openAttention"
        >
          <template #item="{ item }">
            <span class="fw-semibold">{{ item.text }}</span>
          </template>
          <template #detail="{ item }">{{ item.detail }}</template>
        </AppNotice>
        <div v-if="shown.tiles.length" class="af-summary-tiles">
          <component
            :is="tile.to ? 'router-link' : 'div'"
            v-for="tile in shown.tiles"
            :key="tile.status"
            :to="tile.to || undefined"
            class="card af-summary-tile"
            :class="`af-summary-${tile.status}`"
          >
            <span class="card-body">
              <span class="fw-bold d-block text-truncate" :title="tile.label"
                ><FaIcon :icon="tile.icon" :fixedwidth="true" class="af-summary-icon me-2" />{{ tile.label }}</span
              >
              <span class="af-summary-number">{{ number(tile.n) }}</span>
            </span>
          </component>
        </div>
        <div ref="tables" class="af-summary-tables">
          <ul class="nav nav-tabs mb-0">
            <li v-for="(x, i) in tabs" :key="x.key" class="nav-item">
              <a
                class="nav-link"
                :class="{ active: x.key === tab.key }"
                href="#"
                @click.prevent="activeTab = i ? x.key : ''"
              >
                <FaIcon :icon="x.icon" class="me-1" />
                {{ x.label }}
                <span class="badge af-tab-count ms-1">{{ number(x.count) }}</span>
              </a>
            </li>
          </ul>
          <div class="card tab-card-flush-card">
            <div class="card-body">
              <AppLinkedTable
                :key="tab.key"
                :max="fit"
                :rowKey="tab.rowKey || 'id'"
                :columns="tab.columns"
                :rows="tab.rows"
                :to="tab.to"
                :empty="query ? t('search.noResults', { query }) : tab.empty"
              >
                <!-- a link of its own : it opens in a new tab too -->
                <template #cell-lastJob="{ row }">
                  <router-link v-if="linkTo(`/jobs/${row.lastJob}`)" :to="`/jobs/${row.lastJob}`" @click.stop
                    >#{{ row.lastJob }}</router-link
                  >
                  <template v-else>#{{ row.lastJob }}</template>
                </template>
              </AppLinkedTable>
            </div>
          </div>
        </div>
      </div>
    </AppSettings>
  </AppSettingsPage>
</template>
