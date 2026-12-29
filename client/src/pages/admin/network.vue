<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Resources > Network : the HTTP requests the   */
/*  server gets (incoming) and those it makes to the runners, the */
/*  secret stores, the notification channels... (outgoing) : how  */
/*  many, how many failed, now, today and in the last days, and   */
/*  what was requested in each hour (AppUsageHistory).            */
/*                                                                */
/******************************************************************/
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { UNITS } from '@/lib/columnFilter';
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
const { hours, before, beforeTitle, shown } = history;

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
  // a bar : the share of all the requests
  const share = (n) => ({ percent: now.requests ? (n / now.requests) * 100 : 0 });
  const live = (way) => ({ notes: network.value ? [perMinute(network.value[way].perMinute)] : [] });
  return [
    figure(t('networkPage.incoming'), (r) => r.in.requests, number, { ...share(now.in.requests), ...live('incoming') }),
    figure(t('networkPage.outgoing'), (r) => r.out.requests, number, {
      ...share(now.out.requests),
      ...live('outgoing'),
    }),
    figure(t('networkPage.failedRequests'), (r) => r.failed, number, {
      ...{ better: 'down', level: 'error' },
      ...share(now.failed),
    }),
    figure(t('networkPage.responseTime'), (r) => r.in.averageMs, time, {
      better: 'down',
      // (its bar : beside the slowest one)
      percent: now.in.highestMs ? (now.in.averageMs / now.in.highestMs) * 100 : 0,
      fact: `${t('usagePage.highest')}: ${time(now.in.highestMs)}`,
    }),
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

// ─── what was requested, the days shown ───────────────────────────────────────

// (their midnights, on the clock of the user's time zone ; '' until the history says which they are)
const momentOf = (wall) => Time.fromWallClock(wall, Time.zone());
const range = computed(() => (shown.value ? `from=${momentOf(shown.value.at)}&to=${momentOf(shown.value.end)}` : ''));
// the days last asked for, and those of the rows
let asked = '';
const readRange = ref('');
const {
  data: requested,
  failed: namesFailed,
  load: loadNames,
} = useLiveRead(
  () => {
    asked = range.value;
    return `/api/v2/system/network/requests?${asked || `from=${new Date().toISOString()}`}`;
  },
  { failedText, everyMs: () => HISTORY_READ_MS },
);
watch(requested, () => (readRange.value = asked), { flush: 'sync' });
watch(range, () => loadNames());
// the last ones stay, dimmed, until those of the days shown are read
const waiting = computed(() => !!requested.value && !namesFailed.value && readRange.value !== range.value);
const rows = computed(() => (requested.value?.names || []).map((r) => ({ ...r, key: `${r.at}/${r.way}/${r.name}` })));
const count = (key, label, value, unit = UNITS.plain) => ({
  key,
  label,
  keep: true,
  class: 'text-end',
  value: (r) => value(r[key]),
  sortValue: (r) => r[key] ?? -1,
  unit,
});
const columns = computed(() => [
  {
    key: 'at',
    label: t('audit.time'),
    keep: true,
    value: (r) => Time.format(r.at),
    sortValue: (r) => Date.parse(r.at),
  },
  { key: 'name', label: t('networkPage.pathOrHost'), value: (r) => r.name || t('networkPage.others') },
  {
    key: 'way',
    label: t('networkPage.direction'),
    keep: true,
    value: (r) => t(`networkPage.${r.way === 'in' ? 'in' : 'out'}`),
  },
  count('requests', t('networkPage.requests'), number),
  count('failed', t('networkPage.failedColumn'), number),
  count('averageMs', t('networkPage.averageTime'), time, UNITS.milliseconds),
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
    :figures="figures"
    :parts="parts"
    :bar="bar"
    :chart="t('networkPage.chart')"
    :rows="rows.length"
    :tableRead="!!readRange || namesFailed"
    @refresh="loadNames(true)"
  >
    <template #failed>{{ failedText() }}</template>
    <div :class="{ 'af-insight-loading': waiting }">
      <!-- the last ones only -->
      <div v-if="requested?.more" class="alert alert-info py-2">
        {{ t('insights.lastRows', { n: number(rows.length) }) }}
      </div>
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
