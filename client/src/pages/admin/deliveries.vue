<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Connections > Notifications : those of        */
/*  the last days, those sent and those that were not, and why. A */
/*  row opens the job it was about, while there is one.           */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { EMPTY_CELL, PILL, pill } from '@/lib/tableCells';
import { successRate } from '@/lib/insights';
import { useInsight } from '@/composables/useInsight';

const { t, te, locale } = useI18n();
const insight = useInsight('/api/v2/system/notifications', () => t('deliveriesPage.failedLoad'), { kept: 'usage' });
const number = (n) => new Intl.NumberFormat(locale.value).format(n);
const all = computed(() => insight.data.value?.notifications || []);
// of the day picked
const rows = computed(() => all.value.filter((d) => insight.inDay(d.created_at)));
const picked = computed(() => rows.value.find((d) => d.id === insight.row.value) || null);

const OUTCOMES = { sent: PILL.green, failed: PILL.red, skipped: PILL.grey };
// the reasons the app itself gives (server lib/notifiers.js, models/job.model.js) ; any other is the
// answer of the channel's server, shown as it came
const REASONS = {
  'no such channel': 'noChannel',
  'turned off': 'turnedOff',
  'Host URL is not set': 'noUrl',
  'no active mail channel': 'noActive',
  'no mail server': 'noServer',
};
const reasonText = (d) => (REASONS[d.error] ? t(`deliveriesPage.reasons.${REASONS[d.error]}`) : d.error);
const eventText = (d) => (te(`deliveriesPage.events.${d.event}`) ? t(`deliveriesPage.events.${d.event}`) : d.event);

const columns = computed(() => [
  {
    key: 'created_at',
    label: t('audit.time'),
    keep: true,
    value: (d) => Time.format(d.created_at),
    sortValue: (d) => Date.parse(d.created_at) || 0,
  },
  { key: 'channel', label: t('deliveriesPage.channel') },
  {
    key: 'type',
    label: t('deliveriesPage.type'),
    keep: true,
    value: (d) => d.type && t(`settings.notificationChannels.type_${d.type}`),
  },
  { key: 'event', label: t('deliveriesPage.event'), value: eventText },
  { key: 'form', label: t('summaryPage.form') },
  { key: 'recipients', label: t('deliveriesPage.recipients') },
  {
    key: 'outcome',
    label: t('audit.outcome'),
    keep: true,
    html: (d) => pill(OUTCOMES[d.outcome], t(`deliveriesPage.${d.outcome}`)),
  },
  { key: 'error', label: t('deliveriesPage.reason'), value: reasonText },
  { key: 'job_id', label: t('hostChangesPage.job'), keep: true, class: 'text-end' },
]);
// ─── the figures and the chart ────────────────────────────────────────────────

const counts = computed(() =>
  (picked.value ? [picked.value] : all.value).map((d) => ({ at: d.created_at, [d.outcome]: 1 })),
);
const parts = computed(() => [
  { key: 'failed', label: t('deliveriesPage.failed'), tone: 'red' },
  { key: 'sent', label: t('deliveriesPage.sent'), tone: 'green' },
  { key: 'skipped', label: t('deliveriesPage.skipped'), tone: 'grey' },
]);
const percent = (share) =>
  new Intl.NumberFormat(locale.value, { style: 'percent', maximumFractionDigits: 1 }).format(share);
const figures = computed(() => {
  const now = picked.value ? [picked.value] : rows.value;
  // (the whole of a period only : a day or a row has none before it)
  const before = (!insight.day.value && !picked.value && insight.previous.value?.notifications) || null;
  const figure = (label, of, text = number, more = {}) => ({
    label,
    value: text(of(now)),
    now: of(now),
    before: before && of(before),
    beforeText: before ? text(of(before)) : '',
    ...more,
  });
  const some = (outcome) => (list) => list.filter((d) => d.outcome === outcome).length;
  const share = (list) => successRate({ succeeded: some('sent')(list), failed: some('failed')(list) });
  return [
    figure(t('deliveriesPage.title'), (list) => list.length),
    // (none sent : 0%)
    figure(t('statisticsPage.successRate'), share, (n) => percent(n ?? 0), { rate: true, better: 'up' }),
    figure(t('deliveriesPage.failed'), some('failed'), number, { better: 'down' }),
    figure(t('deliveriesPage.skipped'), some('skipped')),
  ];
});
</script>

<template>
  <AppInsight
    :insight="insight"
    name="observability/notifications"
    icon="bell"
    words="deliveriesPage"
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
      exportName="notifications"
      :empty="t('deliveriesPage.empty')"
      @pick="(id) => (insight.row.value = id)"
    >
      <template #cell-job_id="{ row }">
        <RouterLink v-if="row.job_exists" :to="`/jobs/${row.job_id}`" @click.stop>{{ row.job_id }}</RouterLink>
        <template v-else>{{ row.job_id ?? EMPTY_CELL }}</template>
      </template>
    </AppLinkedTable>
  </AppInsight>
</template>
