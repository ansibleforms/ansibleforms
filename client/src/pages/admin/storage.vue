<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Resources > Storage : the disk the app writes */
/*  to in four figures (its size, used, free, what the folders    */
/*  take), then the persistent folders, a row each, the biggest   */
/*  first : its size, its share of its disk and the room left     */
/*  there, its files and when one last changed. Measured by the   */
/*  server every few minutes at most, and again by Refresh.       */
/*                                                                */
/******************************************************************/
import { computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import Helpers from '@/lib/Helpers';
import Time from '@/lib/Time';
import { rememberListRows } from '@/lib/listSkeleton';
import { tableSkeleton } from '@/lib/pageSkeleton';
import { usageLevel } from '@/lib/usage';
import { useLiveRead } from '@/composables/useLiveRead';

const { t, locale } = useI18n();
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
// the figures above the table : the disk the app writes to, its room used and free, and what the
// folders take of it ; each with its share of the disk, a dash for what the server cannot read
const figures = computed(() => {
  const { disk, folders } = storage.value;
  const total = disk?.totalBytes ?? null;
  const taken = folders.reduce((sum, f) => sum + f.bytes, 0);
  // folders on several disks have no share of one
  const oneDisk = total && folders.every((f) => f.diskBytes === total);
  const level = usageLevel(disk?.usedPercent ?? null);
  const figureOf = (key, bytes, diskPercent, more = {}) => ({
    key,
    label: t(`storagePage.${key}`),
    value: bytes === null ? '–' : Helpers.humanFileSize(bytes),
    share: shareOf({ bytes, diskPercent }),
    ...more,
  });
  return [
    figureOf('total', total, disk && 100, { hint: disk?.path }),
    figureOf('used', disk?.usedBytes ?? null, disk && disk.usedPercent, {
      tone: { error: 'text-danger', warning: 'text-warning-emphasis' }[level],
      // not by the colour alone
      warning: level === 'ok' ? '' : t(level === 'error' ? 'resourcesPage.veryHigh' : 'resourcesPage.high'),
    }),
    figureOf('free', disk?.freeBytes ?? null, disk && 100 - disk.usedPercent),
    figureOf('folders', taken, oneDisk ? Math.round((taken / total) * 1000) / 10 : null),
  ];
});
// a column of numbers : shown in words, sorted by the number
const figure = (key, label, value) => ({
  key,
  label,
  keep: true,
  class: 'text-end',
  value: (f) => (f[key] === null ? '' : value(f)),
  sortValue: (f) => f[key] ?? -1,
});
const columns = computed(() => [
  { key: 'name', label: t('storagePage.folder') },
  figure('bytes', t('storagePage.size'), (f) => Helpers.humanFileSize(f.bytes)),
  // (sorted by the bytes, finer than its tenths)
  { ...figure('diskPercent', t('storagePage.share'), shareOf), sortValue: (f) => f.bytes / (f.diskBytes || Infinity) },
  figure('freeBytes', t('storagePage.free'), (f) => Helpers.humanFileSize(f.freeBytes)),
  figure('files', t('storagePage.files'), (f) => number(f.files)),
  {
    key: 'changedAt',
    label: t('storagePage.changed'),
    keep: true,
    value: (f) => f.changedAt && Time.format(f.changedAt),
    sortValue: (f) => Date.parse(f.changedAt) || 0,
  },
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
      <template #actions>
        <AppRefreshButton :action="() => load(true)" :label="t('health.refresh')" />
      </template>
      <template #aboveCard>
        <AppSkeleton v-if="!storage" class="mb-3" shape="figures" :count="4" />
        <div v-else class="af-insight-figures mb-3">
          <div v-for="f in figures" :key="f.key" class="card">
            <div class="card-body">
              <AppInsightFigure :figure="f" :title="f.hint">
                <template #note>
                  <i18n-t v-if="f.share" keypath="storagePage.ofDisk" scope="global">
                    <template #share
                      ><span class="fw-semibold" :class="f.tone">{{ f.share }}</span></template
                    >
                  </i18n-t>
                  <template v-else>–</template>
                  <span v-if="f.warning" class="fw-semibold ms-2" :class="f.tone"
                    ><FaIcon icon="triangle-exclamation" class="me-1" />{{ f.warning }}</span
                  >
                </template>
              </AppInsightFigure>
            </div>
          </div>
        </div>
      </template>
      <AppSkeleton v-if="!storage" shape="table" v-bind="tableSkeleton(route.path, 'storage')" />
      <AppLinkedTable
        v-else
        :columns="columns"
        :rows="storage.folders"
        rowKey="path"
        exportName="storage"
        :empty="t('storagePage.none')"
      />
    </AppSettings>
  </AppSettingsPage>
</template>
