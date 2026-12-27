<script setup>
/******************************************************************/
/*                                                                */
/*  AppUsageBoard : a page of what the server uses of one thing   */
/*  (Compute, Memory). A card for each of its parts : how much,   */
/*  the last minutes, their average and highest, read again as    */
/*  often as the server measures ; and its last days, of every    */
/*  node (AppUsageHistory). The table has a row per node, or the  */
/*  day's hours when there is one node only.                      */
/*                                                                */
/*  @props:                                                       */
/*      name: String - its address, compute or memory             */
/*      measure: String - what is kept of it : cpu or memory      */
/*      icon, title, description: String - the page's             */
/*      words: String - its texts (now, average, highest, perDay, */
/*             perHour), a key of the locales                     */
/*      parts: Function - (resources) => the cards : { key (of    */
/*             the samples), icon, title, detail, fact ({ label,  */
/*             value }) }                                         */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { formatDuration } from '@/lib/jobTime';
import { usageLevel, usageOver } from '@/lib/usage';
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
  parts: { type: Function, required: true },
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

// ─── the last minutes ─────────────────────────────────────────────────────────

const cards = computed(() => {
  if (!resources.value) return [];
  return props.parts(resources.value).map(({ key, fact, ...card }) => {
    const points = resources.value.history.map((s) => ({ at: s.at, value: s[key] }));
    const now = points.at(-1)?.value ?? null;
    const { average, highest } = usageOver(points.map((p) => p.value));
    const level = usageLevel(now);
    return {
      key,
      ...card,
      value: percent(now),
      percent: now,
      level,
      badge: t(level === 'error' ? 'resourcesPage.veryHigh' : 'resourcesPage.high'),
      chartTitle: t('resourcesPage.history'),
      chart: { points },
      facts: [
        { label: t('usagePage.average'), value: percent(average) },
        { label: t('usagePage.highest'), value: percent(highest) },
        fact,
      ],
    };
  });
});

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
  });
  return [
    {
      label: t(`${props.words}.now`),
      value: day.value ? '–' : percent(cards.value[0]?.percent),
      note: t('usagePage.server'),
      present: true,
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
});
const columns = computed(() => [
  several.value
    ? { key: 'key', label: t('usagePage.node') }
    : {
        key: 'key',
        label: t('usagePage.hour'),
        keep: true,
        value: (r) => Time.format(r.key, 'HH:mm'),
        sortValue: (r) => Date.parse(r.key),
      },
  ...(several.value && !day.value ? [shareColumn('now', t(`${props.words}.now`))] : []),
  shareColumn('average', t('usagePage.average')),
  shareColumn('highest', t('usagePage.highest')),
  {
    key: 'highestAt',
    label: t('usagePage.highestAt'),
    keep: true,
    value: (r) => Time.format(r.highestAt, 'HH:mm'),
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
    :cards="cards"
    :count="3"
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
