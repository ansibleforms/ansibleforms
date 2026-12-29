<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Connections > Repositories : the pulls and    */
/*  pushes of a period, who or what started each, how long it     */
/*  took and why it failed. The figures and the chart count all   */
/*  of them, the table has the last ones.                         */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { UNITS } from '@/lib/columnFilter';
import { formatMilliseconds } from '@/lib/milliseconds';
import { EMPTY_CELL, PILL, pill } from '@/lib/tableCells';
import { useInsight } from '@/composables/useInsight';

const { t, locale } = useI18n();
const insight = useInsight('/api/v2/system/repositories', () => t('repositoryHistoryPage.failedLoad'), {
  kept: 'usage',
  readsDay: true,
  counted: true,
});
// (of the day picked, once read)
const read = computed(() => insight.dayData.value || insight.data.value);
const rows = computed(() => read.value?.operations || []);
const picked = computed(() => rows.value.find((o) => o.id === insight.row.value) || null);

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
const time = (ms) => formatMilliseconds(ms, locale.value);
// the user, or what started it ; nobody knows it of one whose node went away
const startedBy = (o) => {
  if (o.source === 'user') return o.user;
  return o.source === 'unknown' ? EMPTY_CELL : t(`repositoryHistoryPage.sources.${o.source}`);
};
const reason = (o) => (o.error === 'interrupted' ? t('repositoryHistoryPage.interrupted') : o.error);

// ─── the figures and the chart ────────────────────────────────────────────────

/**
 * What one operation counts for, as the server counts a period's.
 *
 * Args:
 *   o (object): the operation.
 *
 * Returns:
 *   object: { pulls, pushes, failed, succeeded, milliseconds }.
 */
function totalsOf(o) {
  const [pushes, failed] = [Number(o.action === 'push'), Number(o.status === 'failed')];
  return { pulls: 1 - pushes, pushes, failed, succeeded: 1 - failed, milliseconds: failed ? 0 : o.duration_ms };
}
// the average of those that succeeded : one that fails at once says nothing of how long it takes
const average = (sum) => (sum.succeeded ? sum.milliseconds / sum.succeeded : null);
const figures = computed(() => {
  const now = picked.value ? totalsOf(picked.value) : read.value?.totals;
  if (!now) return [];
  // (the whole of a period only : a day or a row has none before it)
  const before = (!insight.day.value && !picked.value && insight.previous.value?.totals) || null;
  const figure = (label, of, text, more = {}) => ({
    label,
    value: text(of(now)),
    now: of(now),
    before: before && of(before),
    beforeText: before ? text(of(before)) : '',
    ...more,
  });
  return [
    figure(t('repositoryHistoryPage.pulls'), (sum) => sum.pulls, number),
    figure(t('repositoryHistoryPage.pushes'), (sum) => sum.pushes, number),
    figure(t('statisticsPage.failed'), (sum) => sum.failed, number, { better: 'down' }),
    figure(t('repositoryHistoryPage.averageTime'), average, time, { better: 'down' }),
  ];
});
const counts = computed(() => {
  if (!picked.value) return insight.data.value?.hours || [];
  const { action, status, started_at: at } = picked.value;
  return [{ at, [status === 'failed' ? 'failed' : action === 'push' ? 'pushed' : 'pulled']: 1 }];
});
const parts = computed(() => [
  { key: 'failed', label: t('statisticsPage.failed'), tone: 'red' },
  { key: 'pulled', label: t('repositoryHistoryPage.pulls'), tone: 'green' },
  { key: 'pushed', label: t('repositoryHistoryPage.pushes'), tone: 'blue' },
]);

// ─── the pulls and pushes ─────────────────────────────────────────────────────

const columns = computed(() => [
  {
    key: 'started_at',
    label: t('audit.time'),
    keep: true,
    value: (o) => Time.format(o.started_at),
    sortValue: (o) => Date.parse(o.started_at) || 0,
  },
  { key: 'repository', label: t('repositoryHistoryPage.repository') },
  {
    key: 'action',
    label: t('audit.action'),
    keep: true,
    value: (o) => t(`repositoryHistoryPage.actions.${o.action}`),
  },
  { key: 'source', label: t('repositoryHistoryPage.startedBy'), value: startedBy },
  {
    key: 'duration_ms',
    label: t('jobs.duration'),
    keep: true,
    class: 'text-end',
    value: (o) => time(o.duration_ms),
    sortValue: (o) => o.duration_ms ?? -1,
    unit: UNITS.seconds,
  },
  {
    key: 'status',
    label: t('jobs.status'),
    keep: true,
    html: (o) =>
      o.status === 'failed'
        ? pill(PILL.red, t('statisticsPage.failed'))
        : pill(PILL.green, t('statisticsPage.succeeded')),
  },
  { key: 'error', label: t('deliveriesPage.reason'), value: reason },
]);
</script>

<template>
  <AppInsight
    :insight="insight"
    name="observability/repositories"
    icon="fab,git"
    words="repositoryHistoryPage"
    :figures="figures"
    :parts="parts"
    :counts="counts"
    :rows="insight.data.value?.operations.length || 0"
  >
    <div v-if="read?.more" class="alert alert-info py-2">
      {{ t('insights.lastRows', { n: number(rows.length) }) }}
    </div>
    <AppLinkedTable
      :columns="columns"
      :rows="rows"
      pickable
      :picked="picked?.id ?? null"
      exportName="repositories"
      :empty="t('repositoryHistoryPage.empty')"
      @pick="(id) => (insight.row.value = id)"
    />
  </AppInsight>
</template>
