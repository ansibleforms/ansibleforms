<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Overview > Summary : the instance at a        */
/*  glance. What needs attention (only when something does),      */
/*  today's jobs in numbers, the runs of the last seven days, the */
/*  runners and what the server uses, and the last jobs that      */
/*  failed. Each part leads to the page that says more. Read      */
/*  again as things change, while the page is seen (useToday).    */
/*                                                                */
/******************************************************************/
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import axios from 'axios';
import Helpers from '@/lib/Helpers';
import Time from '@/lib/Time';
import { countsByDay, OUTCOMES, outcomeParts, successRate, totalOf } from '@/lib/insights';
import { launchedByText } from '@/lib/jobTypes';
import { jobsPath } from '@/lib/jobsPath';
import { rememberListRows } from '@/lib/listSkeleton';
import { checkLabel, checksToSay, checkValue } from '@/lib/healthChecks';
import { remembered } from '@/lib/menuMemory';
import { cellText, textsMatch } from '@/lib/recordSearch';
import { mayOpen } from '@/lib/routePermission';
import { usageLevel } from '@/lib/usage';
import { useInsight } from '@/composables/useInsight';
import { useLiveEvent } from '@/composables/useLiveEvent';
import { useLiveRead } from '@/composables/useLiveRead';
import { useToday } from '@/composables/useToday';
import { useAppStore } from '@/stores/app';

const { t, locale } = useI18n();
const router = useRouter();
const store = useAppStore();

// ─── reading ──────────────────────────────────────────────────────────────────

const {
  authenticated,
  summary,
  tiles,
  ready: todayReady,
  load,
} = useToday({
  failedText: () => t('summaryPage.failedLoad'),
  onRead: (refresh) => {
    loadChecks(refresh);
    loadWeek(refresh);
  },
});

// the runs of the last seven days : again every minute at most
const WEEK_DAYS = 7;
const WEEK_MS = 60000;
const week = useInsight('/api/v2/system/statistics', () => t('statisticsPage.failedLoad'), { period: WEEK_DAYS });
let weekAt = Date.now();
/**
 * Reads the runs again, when it is time to (useInsight reads them the first time).
 *
 * Args:
 *   refresh (boolean): now, however recent the last reading.
 */
function loadWeek(refresh = false) {
  if (!refresh && Date.now() - weekAt < WEEK_MS) return;
  weekAt = Date.now();
  week.load(!refresh);
}

// the runners, and what the server uses
const SYSTEM_MS = 30000;
const capacity = useLiveRead('/api/v2/system/capacity', {
  failedText: () => t('summaryPage.capacityFailed'),
  everyMs: () => SYSTEM_MS,
});
const resources = useLiveRead('/api/v2/system/resources', {
  failedText: () => t('resourcesPage.failedLoad'),
  everyMs: () => SYSTEM_MS,
});
useLiveEvent('runners', () => capacity.data.value && capacity.load());
useLiveEvent('jobs', () => capacity.data.value && capacity.load());

const refreshAll = () => Promise.all([load(true), capacity.load(true), resources.load(true)]);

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

// drawn once every part is read, or could not be, so nothing moves
const read = ({ data, failed }) => !!data.value || failed.value;
const ready = computed(() => todayReady.value && read(week) && read(capacity) && read(resources));

// ─── what needs attention ─────────────────────────────────────────────────────

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
const percent = (share) =>
  new Intl.NumberFormat(locale.value, { style: 'percent', maximumFractionDigits: 1 }).format(share);
// a page is a link only for who may open it ; the page that says it where one of its own is not there
const INSTEAD = {
  '/observability/runners': '/observability/topology',
  '/observability/compute': '/observability/resources',
  '/observability/memory': '/observability/resources',
  '/observability/storage': '/observability/resources',
};
const isPage = (path) => router.resolve(path).name !== '/unknown';
const linkTo = (path) => {
  const to = isPage(path) ? path : INSTEAD[path];
  return to && isPage(to) && mayOpen(to, store.profile?.options) ? to : null;
};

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
      to: '/observability/topology',
    },
    runners?.down.length && {
      key: 'down',
      text: t('summaryPage.notConnected'),
      detail: names(runners.down),
      to: '/observability/topology',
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
      to: '/observability/storage',
    },
    // the other checks of the Status page : a line for each problem, one for all the warnings
    ...errors.map((c) => ({
      key: `check-${c.key}`,
      text: checkLabel(t, c.key),
      detail: checkValue(c.value),
      to: '/observability/status',
    })),
    warnings.length && {
      key: 'checks',
      text: t('summaryPage.checksWarning'),
      detail: warnings.map((c) => checkLabel(t, c.key)).join(', '),
      to: '/observability/status',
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

// closed with its × : until the page is entered or loaded again
const noticeClosed = ref(false);

// ─── the last seven days ──────────────────────────────────────────────────────

const weekPage = computed(() => linkTo('/observability/statistics') && `/observability/statistics?days=${WEEK_DAYS}`);
const failuresPage = computed(() => linkTo('/observability/host-failures'));
const parts = computed(() => outcomeParts(t));
const byDay = computed(() => countsByDay(week.data.value?.hours || [], OUTCOMES, WEEK_DAYS));
const figures = computed(() => {
  const total = totalOf(week.data.value?.forms || []);
  const before = week.previous.value && totalOf(week.previous.value.forms);
  const figure = (label, of, text, more) => ({
    label,
    value: text(of(total)),
    now: of(total),
    before: before && of(before),
    beforeText: before ? text(of(before)) : '',
    ...more,
  });
  return [
    figure(t('statisticsPage.runs'), (sum) => sum.runs, number),
    figure(t('statisticsPage.successRate'), successRate, (share) => percent(share ?? 0), { rate: true, better: 'up' }),
    figure(t('statisticsPage.failedRuns'), (sum) => sum.failed, number, { better: 'down' }),
  ];
});

// ─── the runners and the server ───────────────────────────────────────────────

/**
 * What a share of the server's says on its card.
 *
 * Args:
 *   used (number|null): the share, in percent.
 *
 * Returns:
 *   object: the card's value, percent, level and badge.
 */
function usage(used) {
  const level = usageLevel(used);
  return {
    value: used === null ? '–' : percent(used / 100),
    percent: used,
    level,
    badge: t(level === 'error' ? 'resourcesPage.veryHigh' : 'resourcesPage.high'),
  };
}
const usedOf = (part) =>
  part
    ? t('resourcesPage.usedOf', {
        used: Helpers.humanFileSize(part.usedBytes),
        total: Helpers.humanFileSize(part.totalBytes),
      })
    : t('resourcesPage.unknown');
const system = computed(() => {
  const { cpu, memory, disk } = resources.data.value || {};
  // (no builder, which runs no job ; one turned off with a job still on it is not waited for)
  const runners = (capacity.data.value?.runners || []).filter((r) => r.kind !== 'builder' && r.state !== 'off');
  const connected = runners.filter((r) => r.state !== 'down').length;
  const sum = (key) => runners.reduce((all, r) => all + r[key], 0);
  return [
    {
      key: 'runners',
      icon: 'rocket',
      title: t('sidebar.runners'),
      to: linkTo('/observability/runners'),
      hint: t('topologyPage.connected', { n: number(connected), total: number(runners.length) }),
      value: capacity.data.value ? `${number(connected)} / ${number(runners.length)}` : '–',
      percent: runners.length ? (connected / runners.length) * 100 : null,
      level: connected < runners.length ? 'error' : 'ok',
      badge: t('summaryPage.disconnected'),
      detail: t('topologyPage.running', { n: number(sum('running')) }),
      detailEnd: t('summaryPage.waiting', { n: number(sum('waiting')) }),
    },
    {
      key: 'compute',
      icon: 'microchip',
      title: t('summaryPage.compute'),
      to: linkTo('/observability/compute'),
      ...usage(cpu?.usedPercent ?? null),
      detail: cpu ? t('resourcesPage.cores', { n: number(cpu.cores) }) : t('resourcesPage.unknown'),
    },
    {
      key: 'memory',
      icon: 'memory',
      title: t('summaryPage.memory'),
      to: linkTo('/observability/memory'),
      ...usage(memory?.usedPercent ?? null),
      detail: usedOf(memory),
    },
    {
      key: 'storage',
      icon: 'sd-card',
      title: t('summaryPage.storage'),
      to: linkTo('/observability/storage'),
      ...usage(disk?.usedPercent ?? null),
      detail: usedOf(disk),
    },
  ];
});

// ─── the last jobs that failed ────────────────────────────────────────────────

const failureColumns = computed(() => [
  {
    key: 'end',
    label: t('audit.time'),
    keep: true,
    value: (j) => j.end && Time.format(j.end),
    sortValue: (j) => Date.parse(j.end) || 0,
  },
  { key: 'form', label: t('summaryPage.form') },
  // (none when it failed before it reached one)
  { key: 'hosts', label: t('summaryPage.host'), value: (j) => (j.hosts || []).join(', ') },
  { key: 'error', label: t('summaryPage.error') },
  { key: 'user', label: t('jobs.launchedBy'), value: launchedByText },
  { key: 'id', label: t('summaryPage.job'), keep: true, class: 'text-end' },
]);
// ─── the search : each part keeps what has the text typed ─────────────────────────────────────

const filter = ref('');
const query = computed(() => filter.value.trim());
const has = (...texts) => textsMatch(query.value, texts);
const shown = computed(() => ({
  attention: attention.value.filter((item) => has(item.text, item.detail)),
  tiles: tiles.value.filter((x) => has(x.label)),
  // (a chart is whole or not there)
  week: has(t('insights.lastDays', { n: number(WEEK_DAYS) }), ...figures.value.map((f) => f.label)),
  system: system.value.filter((card) => has(card.title, card.value, card.detail, card.detailEnd)),
  failures: (summary.value.failures || []).filter((j) =>
    has(...failureColumns.value.map((column) => cellText(column, j))),
  ),
}));
const nothing = computed(
  () => !!query.value && !Object.values(shown.value).some((part) => (Array.isArray(part) ? part.length : part)),
);
// its grey copy the next time (AppSkeleton 'summary') : the notice's lines and the failures as now
watch(
  () => ready.value && [attention.value.length, summary.value.failures?.length || 0],
  (now) => {
    if (!now) return;
    rememberListRows('summary/attention', now[0], now[0]);
    rememberListRows('summary/failures', now[1], now[1]);
  },
);
</script>

<template>
  <AppSettingsPage>
    <AppSettings
      v-if="authenticated"
      icon="clipboard-list"
      :title="t('summaryPage.title')"
      :description="t('summaryPage.description')"
      bare
    >
      <template #headerActions>
        <BsSearch v-model="filter" />
      </template>
      <template #actions>
        <AppRefreshButton :action="refreshAll" :label="t('health.refresh')" />
      </template>
      <AppSkeleton v-if="!ready" shape="summary" />
      <div v-else-if="nothing" class="text-body-secondary fst-italic py-2">
        {{ t('search.noResults', { query }) }}
      </div>
      <div v-else class="af-summary">
        <!-- only when something does -->
        <AppNotice
          v-if="shown.attention.length && !noticeClosed"
          icon="triangle-exclamation"
          :title="t('summaryPage.attention')"
          :items="shown.attention"
          :clickable="shown.attention.some((item) => item.to)"
          closable
          @open="openAttention"
          @close="noticeClosed = true"
        >
          <template #item="{ item }">
            <span class="fw-semibold">{{ item.text }}</span>
          </template>
          <template #detail="{ item }">{{ item.detail }}</template>
        </AppNotice>
        <AppTodayTiles v-if="shown.tiles.length" :tiles="shown.tiles" />
        <div v-if="shown.week" class="card">
          <div class="card-body">
            <h6 class="fw-bold">
              <router-link v-if="weekPage" :to="weekPage">{{
                t('insights.lastDays', { n: number(WEEK_DAYS) })
              }}</router-link>
              <template v-else>{{ t('insights.lastDays', { n: number(WEEK_DAYS) }) }}</template>
            </h6>
            <div class="af-summary-week">
              <AppDayChart
                :days="byDay"
                :parts="parts"
                :label="t('statisticsPage.perDay')"
                @pick="weekPage && router.push(weekPage)"
              />
              <div class="af-summary-figures">
                <AppInsightFigure
                  v-for="f in figures"
                  :key="f.label"
                  :figure="f"
                  :days="WEEK_DAYS"
                  :compared="week.compared.value"
                  :kept="!!week.previous.value"
                />
              </div>
            </div>
          </div>
        </div>
        <div v-if="shown.system.length" class="af-gauge-cards af-summary-system">
          <AppGaugeCard v-for="{ key, ...card } in shown.system" :key="key" v-bind="card" />
        </div>
        <div v-if="summary.failures && (!query || shown.failures.length)" class="card">
          <div class="card-body">
            <h6 class="fw-bold">
              <router-link v-if="failuresPage" :to="failuresPage">{{ t('summaryPage.failures') }}</router-link>
              <template v-else>{{ t('summaryPage.failures') }}</template>
            </h6>
            <AppLinkedTable
              :max="5"
              :columns="failureColumns"
              :rows="shown.failures"
              :to="(j) => linkTo(`/jobs/${j.id}`)"
              :empty="t('summaryPage.noFailures')"
            />
          </div>
        </div>
      </div>
    </AppSettings>
  </AppSettingsPage>
</template>
