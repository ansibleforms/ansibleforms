<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Resources > Network : the HTTP requests the   */
/*  server gets (incoming) and those it makes to the runners, the */
/*  secret stores, the notification channels... (outgoing). Each  */
/*  a card : how many a minute, how many failed, the last hour ;  */
/*  then every node's of the last days, and what was requested    */
/*  (AppUsageHistory).                                            */
/*                                                                */
/******************************************************************/
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { chartTop } from '@/lib/insights';
import Time from '@/lib/Time';
import { requestsIn } from '@/lib/usageDays';
import { useLiveRead } from '@/composables/useLiveRead';
import { HISTORY_READ_MS, useUsageDays } from '@/composables/useUsageDays';

const { t, locale } = useI18n();
const failedText = () => t('networkPage.failedLoad');
const live = useLiveRead('/api/v2/system/network', {
  failedText,
  everyMs: (read) => (read?.everySeconds || 15) * 1000,
});
const network = live.data;
const history = useUsageDays('/api/v2/system/network/hours', failedText);
const { hours, before, beforeTitle, day } = history;

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
const perMinute = (n) => t('networkPage.perMinute', { n: number(n) });
/**
 * How long the requests took.
 *
 * Args:
 *   ms (number|null): the average, in milliseconds.
 *
 * Returns:
 *   string: 45 ms, 1.2 s, or an en dash when none ended.
 */
function time(ms) {
  if (ms === null) return '–';
  return ms < 1000
    ? `${number(ms)} ms`
    : `${new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(ms / 1000)} s`;
}

// ─── the last hour ────────────────────────────────────────────────────────────

const cards = computed(() =>
  [
    { key: 'incoming', icon: 'arrow-right-to-bracket' },
    { key: 'outgoing', icon: 'arrow-right-from-bracket' },
  ].map(({ key, icon }) => {
    const way = network.value?.[key];
    if (!way) return { key, icon, title: t(`networkPage.${key}`), value: '–', facts: [] };
    const points = way.history.map((h) => ({ at: h.at, value: h.perMinute }));
    return {
      key,
      icon,
      title: t(`networkPage.${key}`),
      value: perMinute(way.perMinute),
      detail: t('networkPage.lastHour', { n: number(way.requests) }),
      detailEnd: t('networkPage.failed', { n: number(way.failed) }),
      chartTitle: t('networkPage.history'),
      chart: { points, max: chartTop(Math.max(0, ...points.map((p) => p.value))), format: perMinute },
      facts: [
        { label: t('networkPage.averageTime'), value: time(way.averageMs) },
        { label: t('networkPage.underWay'), value: number(way.underWay) },
        {
          label: t(key === 'incoming' ? 'networkPage.topPath' : 'networkPage.topHost'),
          value: way.top ? `${way.top.name} (${number(way.top.requests)})` : '–',
        },
      ],
    };
  }),
);

// ─── the day's figures and the days ───────────────────────────────────────────

const figures = computed(() => {
  const now = requestsIn(hours.value);
  const last = before.value && requestsIn(before.value);
  const figure = (label, of, text = number, more = {}) => ({
    label,
    value: text(of(now)),
    now: of(now),
    before: last && of(last),
    beforeTitle: last && beforeTitle(text(of(last))),
    ...more,
  });
  return [
    figure(t('networkPage.incoming'), (r) => r.in.requests),
    figure(t('networkPage.outgoing'), (r) => r.out.requests),
    figure(t('networkPage.failedRequests'), (r) => r.failed, number, { better: 'down' }),
    figure(t('networkPage.responseTime'), (r) => r.in.averageMs, time, { better: 'down' }),
  ];
});
const parts = computed(() => [
  { key: 'failed', label: t('networkPage.failedColumn'), tone: 'red' },
  { key: 'succeeded', label: t('networkPage.succeeded'), tone: 'green' },
]);
/**
 * A bar of the chart : the requests both ways, those that failed at its bottom.
 *
 * Args:
 *   list (Array): the hours it stands for.
 *
 * Returns:
 *   object: { failed, succeeded, total }.
 */
function bar(list) {
  const { requests, failed } = requestsIn(list);
  return { failed, succeeded: Math.max(0, requests - failed), total: requests };
}

// ─── what was requested, the day shown ────────────────────────────────────────

// (its midnights, on the clock of the user's time zone)
const momentOf = (wall) => Time.fromWallClock(wall, Time.zone());
const shownFrom = computed(() => (history.shown.value ? momentOf(history.shown.value.at) : null));
const {
  data: requested,
  failed: namesFailed,
  load: loadNames,
} = useLiveRead(
  () => {
    const at = day.value || Time.toWallClock(new Date(), Time.zone());
    const [from, to] = [0, 1].map((n) => momentOf(new Date(at.getFullYear(), at.getMonth(), at.getDate() + n)));
    return `/api/v2/system/network/requests?from=${from}&to=${to}`;
  },
  { failedText, everyMs: () => HISTORY_READ_MS },
);
watch(day, () => loadNames());
// the last day's stay, dimmed, until those of the one picked are read
const waiting = computed(() => !!requested.value && !namesFailed.value && requested.value.from !== shownFrom.value);
const rows = computed(() => (requested.value?.names || []).map((r) => ({ ...r, key: `${r.way}/${r.name}` })));
const count = (key, label, value) => ({
  key,
  label,
  keep: true,
  class: 'text-end',
  value: (r) => value(r[key]),
  sortValue: (r) => r[key] ?? -1,
});
const columns = computed(() => [
  { key: 'name', label: t('networkPage.pathOrHost'), value: (r) => r.name || t('networkPage.others') },
  {
    key: 'way',
    label: t('networkPage.direction'),
    keep: true,
    value: (r) => t(`networkPage.${r.way === 'in' ? 'in' : 'out'}`),
  },
  count('requests', t('networkPage.requests'), number),
  count('failed', t('networkPage.failedColumn'), number),
  count('averageMs', t('networkPage.averageTime'), time),
]);
</script>

<template>
  <AppUsageHistory
    name="network"
    icon="network-wired"
    :title="t('networkPage.title')"
    :description="t('networkPage.description')"
    :history="history"
    :live="live"
    :cards="cards"
    :count="2"
    :figures="figures"
    :parts="parts"
    :bar="bar"
    :perDay="t('networkPage.perDay')"
    :perHour="t('networkPage.perHour')"
    :rows="rows.length"
    :tableRead="!!requested || namesFailed"
    @refresh="loadNames(true)"
  >
    <template #failed>{{ failedText() }}</template>
    <div :class="{ 'af-insight-loading': waiting }">
      <AppLinkedTable
        :columns="columns"
        :rows="rows"
        rowKey="key"
        exportName="network"
        :empty="t('usagePage.nothingYet')"
      />
    </div>
  </AppUsageHistory>
</template>
