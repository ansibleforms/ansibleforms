<script setup>
/******************************************************************/
/*                                                                */
/*  AppUsageBoard : a page of what the server uses of one thing   */
/*  (Compute, Memory) : how much now, read again as often as the  */
/*  server measures, and its last days, of every node             */
/*  (AppUsageHistory). The table has a row per node, or the day's */
/*  hours when there is one node only.                            */
/*                                                                */
/*  @props:                                                       */
/*      name: String - its address, compute or memory             */
/*      measure: String - what is kept of it : cpu or memory      */
/*      icon, title, description: String - the page's             */
/*      words: String - its texts (now, average, highest, perDay, */
/*             perHour), a key of the locales                     */
/*      details: Function - (resources, percent) => what the      */
/*             figure of now says more : { notes, hint }          */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { UNITS } from '@/lib/columnFilter';
import { formatDuration } from '@/lib/jobTime';
import { levelFigure } from '@/lib/usage';
import { usageIn } from '@/lib/usageDays';
import { useLiveRead } from '@/composables/useLiveRead';
import { useUsageDays } from '@/composables/useUsageDays';

const props = defineProps({
  name: { type: String, required: true },
  measure: { type: String, required: true },
  icon: { type: String, required: true },
  title: { type: String, required: true },
  description: { type: String, required: true },
  words: { type: String, required: true },
  details: { type: Function, required: true },
});
const { t, locale } = useI18n();
const failedText = () => t('resourcesPage.failedLoad');
const live = useLiveRead('/api/v2/system/resources', {
  failedText,
  everyMs: (read) => (read?.everySeconds || 5) * 1000,
});
const resources = live.data;
const history = useUsageDays('/api/v2/system/resources/hours', failedText);
const { hours, before, beforeTitle, day } = history;

const percent = (n) =>
  n === null || n === undefined
    ? '–'
    : `${new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(n)} %`;
const minutes = (n) => formatDuration(n * 60);

// ─── the day's figures ────────────────────────────────────────────────────────

const byCpu = computed(() => props.measure === 'cpu');
const figures = computed(() => {
  const now = usageIn(hours.value, props.measure);
  const last = before.value && usageIn(before.value, props.measure);
  // (a percentage moves by points)
  const share = (label, of) => ({
    label,
    value: percent(now && of(now)),
    now: now && of(now) / 100,
    before: last && of(last) / 100,
    beforeTitle: last && beforeTitle(percent(of(last))),
    rate: true,
    percent: now && of(now),
  });
  const present = day.value ? null : (resources.value?.history.at(-1)?.[props.measure] ?? null);
  return [
    {
      label: t(`${props.words}.now`),
      value: percent(present),
      present: true,
      ...levelFigure(present, t),
      ...(resources.value ? props.details(resources.value, percent) : {}),
    },
    share(t(`${props.words}.average`), (u) => u.average),
    share(t(`${props.words}.highest`), (u) => u.highest),
    byCpu.value
      ? {
          label: t('usagePage.busy'),
          value: now ? minutes(now.busyMinutes) : '–',
          now: now && now.busyMinutes * 60,
          before: last && last.busyMinutes * 60,
          beforeTitle: last && beforeTitle(minutes(last.busyMinutes)),
          better: 'down',
          // (its share of the time measured)
          percent: now && (now.busyMinutes / now.minutes) * 100,
          // (from none : how long, no share of nothing says it)
          count: minutes(now?.busyMinutes || 0),
        }
      : share(t('usagePage.appShare'), (u) => u.app),
  ];
});

// ─── the days ─────────────────────────────────────────────────────────────────

const chartParts = computed(() => [
  { key: 'average', label: t('usagePage.average'), tone: 'blue' },
  // the rest of the bar : as high as the highest minute
  { key: 'over', says: 'highest', label: t('usagePage.highest'), tone: 'grey' },
]);
/**
 * A bar of the chart : the average, and the highest above it.
 *
 * Args:
 *   list (Array): the hours it stands for.
 *
 * Returns:
 *   object: { average, over, highest, total }, 0 each with nothing measured.
 */
function bar(list) {
  const { average = 0, highest = 0 } = usageIn(list, props.measure) || {};
  return { average, over: Math.max(0, highest - average), highest, total: highest };
}
const chartPercent = (n) => (n ? percent(n) : '–');
// (its scale has a 0)
const axisOrTip = (n) => (n === 100 || n === 50 ? `${n} %` : chartPercent(n));

// ─── the table : the nodes, or the hours of the only one ──────────────────────

const nodes = computed(() => [...new Set(hours.value.map((h) => h.node))]);
const several = computed(() => nodes.value.length > 1);
const rows = computed(() => {
  const row = (key, list) => ({ key, ...usageIn(list, props.measure) });
  return several.value
    ? nodes.value.map((node) =>
        row(
          node,
          hours.value.filter((h) => h.node === node),
        ),
      )
    : hours.value.map((h) => row(h.at, [h])).reverse();
});
const shareColumn = (key, label) => ({
  key,
  label,
  keep: true,
  class: 'text-end',
  value: (r) => percent(r[key]),
  sortValue: (r) => r[key] ?? -1,
  unit: UNITS.percent,
});
const columns = computed(() => [
  several.value
    ? { key: 'key', label: t('usagePage.node') }
    : {
        key: 'key',
        label: t('audit.time'),
        keep: true,
        value: (r) => Time.format(r.key),
        sortValue: (r) => Date.parse(r.key),
      },
  ...(several.value && !day.value ? [shareColumn('now', t(`${props.words}.now`))] : []),
  shareColumn('average', t('usagePage.average')),
  shareColumn('highest', t('usagePage.highest')),
  {
    key: 'highestAt',
    label: t('usagePage.highestAt'),
    keep: true,
    value: (r) => Time.format(r.highestAt),
    sortValue: (r) => Date.parse(r.highestAt),
  },
  byCpu.value
    ? {
        key: 'busyMinutes',
        label: t('usagePage.busy'),
        keep: true,
        class: 'text-end',
        value: (r) => minutes(r.busyMinutes),
        sortValue: (r) => r.busyMinutes,
        unit: UNITS.wholeMinutes,
      }
    : shareColumn('app', t('usagePage.appShare')),
]);
</script>

<template>
  <AppUsageHistory
    :name="name"
    :icon="icon"
    :title="title"
    :description="description"
    :history="history"
    :live="live"
    :figures="figures"
    :parts="chartParts"
    :max="100"
    :format="axisOrTip"
    :bar="bar"
    :perDay="t(`${words}.perDay`)"
    :perHour="t(`${words}.perHour`)"
    :rows="rows.length"
  >
    <template #failed>{{ failedText() }}</template>
    <AppLinkedTable
      :columns="columns"
      :rows="rows"
      rowKey="key"
      :exportName="name"
      :empty="t('usagePage.nothingYet')"
    />
  </AppUsageHistory>
</template>
