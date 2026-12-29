<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Insights > Approvals : the approvals of the   */
/*  last days, how each one ended, who decided it and how long    */
/*  its job waited. A row opens the job it was about, while there */
/*  is one.                                                       */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { UNITS } from '@/lib/columnFilter';
import { formatDuration } from '@/lib/jobTime';
import { EMPTY_CELL, PILL, pill } from '@/lib/tableCells';
import { useInsight } from '@/composables/useInsight';

const { t, locale } = useI18n();
const insight = useInsight('/api/v2/system/approvals', () => t('approvalsPage.failedLoad'), { kept: 'usage' });
const number = (n) => new Intl.NumberFormat(locale.value).format(n);
const all = computed(() => insight.data.value?.approvals || []);
// of the day picked
const rows = computed(() => all.value.filter((a) => insight.inDay(a.decided_at)));
const picked = computed(() => rows.value.find((a) => a.id === insight.row.value) || null);

// how one ended : one that timed out counts as that only, whatever it became
const endOf = (a) => (a.timed_out ? 'timedOut' : a.result === 'approve' ? 'approved' : 'rejected');
const resultPill = (a) => {
  if (a.timed_out)
    return pill(PILL.orange, t(a.result === 'approve' ? 'jobs.timedOutApproved' : 'jobs.timedOutRejected'));
  return pill(a.result === 'approve' ? PILL.green : PILL.red, t(`approvalsPage.${endOf(a)}`));
};

const columns = computed(() => [
  {
    key: 'decided_at',
    label: t('audit.time'),
    keep: true,
    value: (a) => Time.format(a.decided_at),
    sortValue: (a) => Date.parse(a.decided_at) || 0,
  },
  { key: 'form', label: t('summaryPage.form') },
  { key: 'title', label: t('approvalsPage.approval') },
  { key: 'user', label: t('approvalsPage.decidedBy') },
  { key: 'on_behalf_of', label: t('approvalsPage.onBehalfOf') },
  {
    key: 'waited_seconds',
    label: t('approvalsPage.waited'),
    keep: true,
    class: 'text-end',
    value: (a) => formatDuration(a.waited_seconds),
    sortValue: (a) => a.waited_seconds ?? -1,
    unit: UNITS.minutes,
  },
  { key: 'result', label: t('audit.outcome'), keep: true, html: resultPill },
  { key: 'comment', label: t('jobs.voteComment') },
  { key: 'job_id', label: t('hostChangesPage.job'), keep: true, class: 'text-end' },
]);

// ─── the figures and the chart ────────────────────────────────────────────────

const counts = computed(() =>
  (picked.value ? [picked.value] : all.value).map((a) => ({ at: a.decided_at, [endOf(a)]: 1 })),
);
const parts = computed(() => [
  { key: 'rejected', label: t('approvalsPage.rejected'), tone: 'red' },
  { key: 'timedOut', label: t('approvalsPage.timedOut'), tone: 'orange' },
  { key: 'approved', label: t('approvalsPage.approved'), tone: 'green' },
]);
// (of those that say how long)
const averageWait = (list) => {
  const waits = list.map((a) => a.waited_seconds).filter((s) => s !== null && s !== undefined);
  return waits.length ? Math.round(waits.reduce((sum, s) => sum + s, 0) / waits.length) : null;
};
const figures = computed(() => {
  const now = picked.value ? [picked.value] : rows.value;
  // (the whole of a period only : a day or a row has none before it)
  const before = (!insight.day.value && !picked.value && insight.previous.value?.approvals) || null;
  const figure = (label, of, text = number, more = {}) => ({
    label,
    value: text(of(now)),
    now: of(now),
    before: before && of(before),
    beforeText: before ? text(of(before)) : '',
    ...more,
  });
  const some = (end) => (list) => list.filter((a) => endOf(a) === end).length;
  return [
    figure(t('approvalsPage.approved'), some('approved')),
    figure(t('approvalsPage.rejected'), some('rejected')),
    figure(t('approvalsPage.timedOut'), some('timedOut'), number, { better: 'down' }),
    figure(t('statisticsPage.averageWait'), averageWait, formatDuration, { better: 'down' }),
  ];
});
</script>

<template>
  <AppInsight
    :insight="insight"
    name="approvals"
    icon="user-check"
    words="approvalsPage"
    :figures="figures"
    :parts="parts"
    :counts="counts"
    :rows="all.length"
  >
    <AppLinkedTable
      :columns="columns"
      :rows="rows"
      pickable
      :picked="picked?.id ?? null"
      exportName="approvals"
      :empty="t('approvalsPage.empty')"
      @pick="(id) => (insight.row.value = id)"
    >
      <template #cell-job_id="{ row }">
        <RouterLink v-if="row.job_exists" :to="`/jobs/${row.job_id}`" @click.stop>{{ row.job_id }}</RouterLink>
        <template v-else>{{ row.job_id ?? EMPTY_CELL }}</template>
      </template>
    </AppLinkedTable>
  </AppInsight>
</template>
