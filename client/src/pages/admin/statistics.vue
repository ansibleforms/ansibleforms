<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Insights > Statistics : the runs of the last  */
/*  days, how many succeeded and how long they took, a day at a   */
/*  time and form by form. Only the jobs still kept count (the    */
/*  job cleanup removes the old ones).                            */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { UNITS } from '@/lib/columnFilter';
import { formatDuration } from '@/lib/jobTime';
import { launchedByText } from '@/lib/jobTypes';
import { outcomeParts, successRate, totalOf } from '@/lib/insights';
import { useInsight } from '@/composables/useInsight';

const { t, locale } = useI18n();
const insight = useInsight('/api/v2/system/statistics', () => t('statisticsPage.failedLoad'), { readsDay: true });
// (of the day picked, once read)
const forms = computed(() => (insight.dayData.value || insight.data.value)?.forms || []);
const picked = computed(() => forms.value.find((f) => f.form === insight.row.value) || null);
const hours = computed(() =>
  (insight.data.value?.hours || []).filter((h) => !picked.value || h.form === picked.value.form),
);

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
const percent = (share) =>
  new Intl.NumberFormat(locale.value, { style: 'percent', maximumFractionDigits: 1 }).format(share);
const rate = (row) => {
  const share = successRate(row);
  return share === null ? '' : percent(share);
};
// the average of the runs that succeeded : one that fails at once says nothing of how long it takes
const average = (row) => (row.timed ? Math.round(row.seconds / row.timed) : null);

// (a job of a runner each : a workflow's steps wait on their own)
const wait = (row) => (row.waits ? Math.round(row.waited / row.waits) : null);

// ─── the figures and the chart ────────────────────────────────────────────────

const total = computed(() => totalOf(picked.value ? [picked.value] : forms.value));
// the same of the period before, the form picked's alone ; a day has none
const before = computed(() => {
  const list = !insight.day.value && insight.previous.value?.forms;
  return list ? totalOf(picked.value ? list.filter((f) => f.form === picked.value.form) : list) : null;
});
const figures = computed(() => {
  const figure = (label, of, text, more) => {
    const [now, then] = [of(total.value), before.value && of(before.value)];
    return { label, value: text(now), now, before: then, beforeText: text(then), ...more };
  };
  return [
    figure(t('statisticsPage.runs'), (sum) => sum.runs, number),
    figure(t('statisticsPage.successRate'), successRate, (share) => percent(share ?? 0), { rate: true, better: 'up' }),
    figure(t('statisticsPage.failedRuns'), (sum) => sum.failed, number, { better: 'down' }),
    figure(t('statisticsPage.averageDuration'), average, formatDuration, { better: 'down' }),
    figure(t('statisticsPage.averageWait'), wait, formatDuration, { better: 'down' }),
  ];
});
const parts = computed(() => outcomeParts(t));

// ─── the forms ────────────────────────────────────────────────────────────────

const count = (key, label) => ({
  key,
  label,
  keep: true,
  class: 'text-end',
  value: (f) => number(f[key]),
  sortValue: (f) => f[key],
  unit: UNITS.plain,
});
const time = (key, label, seconds) => ({
  key,
  label,
  keep: true,
  class: 'text-end',
  value: (f) => formatDuration(seconds(f)),
  sortValue: (f) => seconds(f) ?? -1,
  unit: UNITS.minutes,
});
const columns = computed(() => [
  { key: 'form', label: t('summaryPage.form') },
  count('runs', t('statisticsPage.runs')),
  count('failed', t('statisticsPage.failed')),
  {
    key: 'rate',
    label: t('statisticsPage.successRate'),
    keep: true,
    class: 'text-end',
    value: rate,
    sortValue: (f) => successRate(f) ?? -1,
    unit: UNITS.ratio,
  },
  time('average', t('statisticsPage.averageDuration'), average),
  time('longest', t('statisticsPage.longest'), (f) => f.longest),
  time('wait', t('statisticsPage.averageWait'), wait),
  count('users', t('statisticsPage.users')),
  { key: 'topUser', label: t('statisticsPage.topUser'), value: (f) => launchedByText(f.topUser) },
  {
    key: 'last',
    label: t('statisticsPage.lastRun'),
    keep: true,
    value: (f) => f.last && Time.format(f.last),
    sortValue: (f) => Date.parse(f.last) || 0,
  },
]);
</script>

<template>
  <AppInsight
    :insight="insight"
    name="statistics"
    icon="chart-column"
    words="statisticsPage"
    :figures="figures"
    :parts="parts"
    :counts="hours"
    :rows="insight.data.value?.forms.length || 0"
  >
    <AppLinkedTable
      :columns="columns"
      :rows="forms"
      rowKey="form"
      pickable
      :picked="picked?.form ?? null"
      exportName="statistics"
      :empty="t('statisticsPage.empty')"
      @pick="(form) => (insight.row.value = form)"
    />
  </AppInsight>
</template>
