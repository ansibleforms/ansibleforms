<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Resources > Storage : the disk the app writes */
/*  to in four figures (its size, used, free, what the folders    */
/*  take), each against what it was before the period picked, and */
/*  day by day in it (as it was at the end of one that is over), */
/*  then the persistent folders, a row each, the biggest first :  */
/*  its size, its share of its disk and the room left there, its  */
/*  files and when one last changed. Measured by the server every */
/*  few minutes at most, and again by Refresh.                    */
/*                                                                */
/******************************************************************/
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import Helpers from '@/lib/Helpers';
import Time from '@/lib/Time';
import { UNITS } from '@/lib/columnFilter';
import { rememberListRows } from '@/lib/listSkeleton';
import { tableSkeleton } from '@/lib/pageSkeleton';
import { diskByDay, measuredBefore } from '@/lib/diskHistory';
import { chartTitle, versusText } from '@/lib/period';
import { levelFigure } from '@/lib/usage';
import { useClickAway } from '@/composables/useClickAway';
import { useLiveRead } from '@/composables/useLiveRead';
import { usePeriod } from '@/composables/usePeriod';

const { t, locale } = useI18n();
const { periodKey, period, keptDays, clock } = usePeriod('usage');
const route = useRoute();
const {
  authenticated,
  data: storage,
  load,
} = useLiveRead('/api/v2/system/storage', { failedText: () => t('storagePage.failedLoad') });
// its grey rows the next time : as many as now
watch(
  storage,
  (read) => read && rememberListRows('storage', Math.max(1, Math.min(read.folders.length, 25)), read.folders.length),
);

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
const percent = (n) =>
  new Intl.NumberFormat(locale.value, { style: 'percent', maximumFractionDigits: 1 }).format(n / 100);
/**
 * A folder's share of its disk, to a tenth : a small folder on a big disk is not nothing.
 *
 * Args:
 *   f (object): the folder.
 *
 * Returns:
 *   string: 12.5%, < 0.1%, or none when its disk could not be read.
 */
function shareOf(f) {
  if (f.diskPercent === null) return '';
  return f.bytes && !f.diskPercent ? `< ${percent(0.1)}` : percent(f.diskPercent);
}
// ─── the disk day by day ──────────────────────────────────────────────────────

// used under free : as high as the disk is big
const parts = computed(() => [
  { key: 'used', label: t('storagePage.used'), tone: 'blue' },
  { key: 'free', label: t('storagePage.free'), tone: 'grey' },
]);
const allDays = computed(() => {
  const { history, disk, folders } = storage.value;
  return diskByDay(history, disk && { ...disk, folders }, keptDays.value, clock());
});
const days = computed(() => allDays.value.filter((d) => d.at >= period.value.from && d.at < period.value.until));
const highest = computed(() => Math.max(...days.value.map((d) => d.total)) || null);
const size = (bytes) => (bytes ? Helpers.humanFileSize(bytes) : '0');
// the day clicked : the figures and the table are that day's ; the same again, or a click beside, now's
const day = ref(null);
const pickDay = (at) => (day.value = +at === +(day.value || 0) ? null : at);
useClickAway(
  () => day.value,
  () => (day.value = null),
);
watch(period, () => (day.value = null));
const title = computed(() =>
  chartTitle(
    t('storagePage.chart'),
    { key: period.value.key, kept: keptDays.value, day: day.value },
    { t, locale: locale.value },
    clock(),
  ),
);
// what is shown, { disk, folders } : now, or the day's, or the last day measured of a period that is over
const shown = computed(() => {
  if (!day.value && period.value.current) return storage.value;
  const of = day.value ? days.value.find((d) => +d.at === +day.value) : days.value.findLast((d) => d.total);
  if (!of) return { disk: null, folders: [] };
  const usedPercent = Math.round((of.used / of.total) * 1000) / 10;
  const disk = {
    path: storage.value.disk?.path,
    totalBytes: of.total,
    usedBytes: of.used,
    freeBytes: of.free,
    usedPercent,
  };
  return { disk, folders: of.folders };
});

// ─── the figures ──────────────────────────────────────────────────────────────

// the disk the app writes to, its room used and free, and what the folders take of it ; each with its
// share of the disk, a dash for what the server cannot read, and how it moved since the last day measured
// before
const lastBefore = computed(() => measuredBefore(allDays.value, day.value || period.value.from));
const versusWords = computed(() =>
  lastBefore.value
    ? versusText(day.value ? null : period.value.key, lastBefore.value.at, { t, locale: locale.value }, clock())
    : '',
);
const figures = computed(() => {
  const { disk, folders } = shown.value;
  const total = disk?.totalBytes ?? null;
  const sumOf = (list) => list.reduce((sum, f) => sum + f.bytes, 0);
  // (not measured that day)
  const taken = shown.value !== storage.value && !folders.length ? null : sumOf(folders);
  const last = lastBefore.value;
  const before = last && { ...last, folders: last.folders.length ? sumOf(last.folders) : null };
  // folders on several disks have no share of one
  const oneDisk = total && taken !== null && folders.every((f) => f.diskBytes === total);
  const figureOf = (key, bytes, diskPercent, more = {}) => ({
    key,
    label: t(`storagePage.${key}`),
    value: bytes === null ? '–' : Helpers.humanFileSize(bytes),
    share: shareOf({ bytes, diskPercent }),
    percent: diskPercent,
    now: bytes,
    before: before?.[key] ?? null,
    beforeTitle:
      before &&
      `${new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }).format(before.at)}: ${size(before[key])}`,
    fine: true,
    ...more,
  });
  return [
    figureOf('total', total, disk && 100, { hint: disk?.path }),
    figureOf('used', disk?.usedBytes ?? null, disk && disk.usedPercent, levelFigure(disk?.usedPercent ?? null, t)),
    figureOf('free', disk?.freeBytes ?? null, disk && 100 - disk.usedPercent),
    figureOf('folders', taken, oneDisk ? Math.round((taken / total) * 1000) / 10 : null),
  ];
});
// ─── the folders ──────────────────────────────────────────────────────────────

// a column of numbers : shown in words, sorted by the number
const figure = (key, label, value, unit) => ({
  key,
  label,
  keep: true,
  class: 'text-end',
  value: (f) => (f[key] === null ? '' : value(f)),
  sortValue: (f) => f[key] ?? -1,
  unit,
});
const columns = computed(() => [
  {
    key: 'changedAt',
    label: t('storagePage.changed'),
    keep: true,
    value: (f) => f.changedAt && Time.format(f.changedAt),
    sortValue: (f) => Date.parse(f.changedAt) || 0,
  },
  { key: 'name', label: t('storagePage.folder') },
  figure('bytes', t('storagePage.size'), (f) => Helpers.humanFileSize(f.bytes), UNITS.megabytes),
  // (sorted by the bytes, finer than its tenths)
  {
    ...figure('diskPercent', t('storagePage.share'), shareOf, UNITS.ratio),
    sortValue: (f) => f.bytes / (f.diskBytes || Infinity),
  },
  figure('freeBytes', t('storagePage.free'), (f) => Helpers.humanFileSize(f.freeBytes), UNITS.megabytes),
  figure('files', t('storagePage.files'), (f) => number(f.files), UNITS.plain),
  { key: 'path', label: t('storagePage.path') },
]);
</script>

<template>
  <AppSettingsPage>
    <AppSettings
      v-if="authenticated"
      icon="sd-card"
      :title="t('storagePage.title')"
      :description="t('storagePage.description')"
    >
      <template #headerActions>
        <AppPeriodSelect v-model="periodKey" :kept="keptDays" />
      </template>
      <template #actions>
        <AppRefreshButton :action="() => load(true)" :label="t('health.refresh')" />
      </template>
      <template #aboveCard>
        <template v-if="!storage">
          <AppSkeleton class="mb-3" shape="figures" :count="4" bars />
          <AppSkeleton class="mb-3" shape="days" />
        </template>
        <div v-else class="af-insight-figures mb-3">
          <div v-for="f in figures" :key="f.key" class="card">
            <div class="card-body">
              <AppInsightFigure :figure="f" :title="f.hint" :versusWords="versusWords">
                <template #note>
                  <i18n-t v-if="f.share" keypath="storagePage.ofDisk" tag="span" scope="global">
                    <template #share
                      ><span class="fw-semibold" :class="f.tone">{{ f.share }}</span></template
                    >
                  </i18n-t>
                  <span v-else>–</span>
                </template>
              </AppInsightFigure>
            </div>
          </div>
        </div>
        <div v-if="storage" class="card mb-3">
          <div class="card-body">
            <h6 class="fw-bold">{{ title }}</h6>
            <AppDayChart
              :days="days"
              :parts="parts"
              :label="title"
              :max="highest"
              :format="size"
              :picked="day"
              @pick="pickDay"
            />
          </div>
        </div>
      </template>
      <AppSkeleton v-if="!storage" shape="table" v-bind="tableSkeleton(route.path, 'storage')" />
      <AppLinkedTable
        v-else
        :columns="columns"
        :rows="shown.folders"
        rowKey="path"
        exportName="storage"
        :empty="t(shown !== storage ? 'storagePage.noneDay' : 'storagePage.none')"
      />
    </AppSettings>
  </AppSettingsPage>
</template>
