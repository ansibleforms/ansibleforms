<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Connections > Runners, and Builders : whether */
/*  they keep up. All of them together : the jobs that run now    */
/*  out of their slots, the most at once, those that ended and    */
/*  how long some waited, today against the day before            */
/*  (AppUsageHistory). Then the last days as a chart, and a table */
/*  of the day : a row per hour and runner. What is of now is     */
/*  read again every few seconds while the page is seen, and at   */
/*  once when a job or a runner changes.                          */
/*                                                                */
/*  @props:                                                       */
/*      kind: String - runners or builders (the route's)          */
/*                                                                */
/******************************************************************/
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { UNITS } from '@/lib/columnFilter';
import { capacityIn } from '@/lib/capacityDays';
import { OUTCOMES, outcomeParts, successRate } from '@/lib/insights';
import { formatDuration } from '@/lib/jobTime';
import { useLiveEvent } from '@/composables/useLiveEvent';
import { useLiveRead } from '@/composables/useLiveRead';
import { useUsageDays } from '@/composables/useUsageDays';

const props = defineProps({
  // runners or builders
  kind: { type: String, required: true },
});
const { t, locale } = useI18n();

const failedText = () => t('capacityPage.failedLoad');
const live = useLiveRead('/api/v2/system/capacity', { failedText, everyMs: () => 10000 });
const { authenticated, data: capacity, load } = live;
// (the runners' hours, or the builders')
const history = useUsageDays('/api/v2/system/capacity/hours', failedText, { only: (hour) => hour.kind === props.kind });
const { hours, before, beforeTitle, day, clearDay } = history;
const builders = computed(() => props.kind === 'builders');
const shown = computed(() => (capacity.value?.runners || []).filter((r) => (r.kind === 'builder') === builders.value));
useLiveEvent('runners', () => authenticated.value && load());
useLiveEvent('jobs', () => authenticated.value && load());

// from one of the two pages to the other : today again
watch(() => props.kind, clearDay);

const number = (n) => new Intl.NumberFormat(locale.value).format(n);

// ─── the day's figures, of all of them together ───────────────────────────────

const together = (list) => capacityIn(list.filter((hour) => !hour.runner));
const outOf = (n, slots) => (slots ? `${number(n)} / ${number(slots)}` : number(n));
const minutes = (n) => formatDuration(n * 60);
/**
 * What the figure of now says : the jobs that run out of the slots, those waiting, how many are connected.
 *
 * Returns:
 *   object: the figure (AppInsightFigure).
 */
function presentFigure() {
  const figure = { label: t('capacityPage.now'), present: true };
  if (day.value) return { ...figure, value: '–', percent: null };
  const sum = (key) => shown.value.reduce((all, r) => all + r[key], 0);
  const running = sum('running');
  const slots = shown.value.length && shown.value.every((r) => r.maxJobs) ? sum('maxJobs') : null;
  // (one turned off with a job still on it is not waited for)
  const on = shown.value.filter((r) => r.state !== 'off');
  const connected = on.filter((r) => r.state !== 'down').length;
  const full = on.length && on.every((r) => r.full);
  const level = connected < on.length ? 'error' : full ? 'warning' : 'ok';
  return {
    ...figure,
    value: outOf(running, slots),
    percent: slots ? Math.min(100, (running / slots) * 100) : null,
    level,
    tone: { error: 'text-danger', warning: 'text-warning-emphasis' }[level],
    warning: level === 'ok' ? '' : t(level === 'error' ? 'capacityPage.disconnected' : 'capacityPage.full'),
    // which ones are gone
    hint:
      on
        .filter((r) => r.state === 'down')
        .map((r) => `${t('capacityPage.disconnected')}: ${r.name}`)
        .join('\n') || null,
    notes: [
      t('capacityPage.waiting', { n: number(sum('waiting')) }),
      t('topologyPage.connected', { n: number(connected), total: number(on.length) }),
    ],
  };
}
const figures = computed(() => {
  const now = together(hours.value);
  const last = before.value && together(before.value);
  // (a day with nothing measured, its jobs only, has no most and no wait to say)
  const figure = (label, of, text, measured, more = {}) => {
    const known = (u) => u && (!measured || u.minutes);
    return {
      label,
      value: known(now) ? text(of(now), now) : '–',
      now: known(now) ? of(now) : null,
      before: known(last) ? of(last) : null,
      beforeTitle: known(last) ? beforeTitle(text(of(last), last)) : null,
      ...more,
    };
  };
  const rate = successRate(now);
  return [
    presentFigure(),
    figure(
      t('capacityPage.most'),
      (u) => u.highest,
      (n, u) => outOf(n, u.maxJobs),
      true,
      {
        percent: now.maxJobs ? Math.min(100, (now.highest / now.maxJobs) * 100) : null,
        fact: now.minutes ? `${t('usagePage.average')}: ${number(now.average)}` : '',
      },
    ),
    figure(t('capacityPage.finished'), (u) => u.finished, number, false, {
      // (its bar : the share that succeeded)
      percent: rate === null ? null : rate * 100,
      fact: `${t('statisticsPage.failed')}: ${number(now.failed)}`,
    }),
    figure(t('capacityPage.waited'), (u) => u.waitingMinutes, minutes, true, {
      better: 'down',
      // (its share of the time measured)
      percent: now.minutes ? (now.waitingMinutes / now.minutes) * 100 : null,
      count: minutes(now.waitingMinutes),
    }),
  ];
});

// ─── the days : the jobs that ended, by how they did ──────────────────────────

const parts = computed(() => outcomeParts(t));
/**
 * A bar of the chart.
 *
 * Args:
 *   list (Array): the hours it stands for.
 *
 * Returns:
 *   object: a number for each way to end, and total.
 */
function bar(list) {
  const all = together(list);
  return { ...Object.fromEntries(OUTCOMES.map((key) => [key, all[key]])), total: all.finished };
}

// ─── the table : each hour of each one, the last hour first ───────────────────

const rows = computed(() =>
  hours.value
    .filter((hour) => hour.runner)
    .map((hour) => ({ ...capacityIn([hour]), key: `${hour.at}/${hour.runner}`, at: hour.at, runner: hour.runner }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.runner.localeCompare(b.runner)),
);
// a column of numbers : empty when it is not known
const count = (key, label, text, known = () => true, unit = UNITS.plain) => ({
  key,
  label,
  keep: true,
  class: 'text-end',
  value: (r) => (known(r) ? text(r[key], r) : ''),
  sortValue: (r) => (known(r) ? r[key] : -1),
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
  { key: 'runner', label: t(builders.value ? 'settings.builders.label' : 'settings.runners.label') },
  count(
    'highest',
    t('capacityPage.most'),
    (n, r) => outOf(n, r.maxJobs),
    (r) => r.minutes,
  ),
  count('waitingMinutes', t('capacityPage.waited'), minutes, (r) => r.minutes, UNITS.wholeMinutes),
  count('downMinutes', t('capacityPage.down'), minutes, (r) => r.downMinutes !== null, UNITS.wholeMinutes),
  count('finished', t('capacityPage.finished'), number),
  count('failed', t('statisticsPage.failed'), number),
]);
</script>

<template>
  <AppUsageHistory
    :key="kind"
    :name="kind === 'builders' ? 'builder-hours' : 'runner-hours'"
    :icon="builders ? 'hammer' : 'rocket'"
    :title="t(`sidebar.${kind}`)"
    :description="t(`capacityPage.${kind}`)"
    :history="history"
    :live="live"
    :figures="figures"
    :parts="parts"
    :bar="bar"
    :perDay="t('capacityPage.perDay')"
    :perHour="t('capacityPage.perHour')"
    :rows="rows.length"
  >
    <template #failed>{{ failedText() }}</template>
    <AppLinkedTable
      :columns="columns"
      :rows="rows"
      rowKey="key"
      :exportName="kind"
      :empty="
        t(shown.length ? 'usagePage.nothingYet' : builders ? 'capacityPage.noBuilders' : 'capacityPage.noRunners')
      "
    />
  </AppUsageHistory>
</template>
