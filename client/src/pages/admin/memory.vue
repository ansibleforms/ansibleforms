<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Resources > Memory : the whole server's, what  */
/*  AnsibleForms itself takes of it, and its JavaScript heap, out */
/*  of the most Node lets it have : full, the app stops.          */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import Helpers from '@/lib/Helpers';

const { t } = useI18n();

const size = (bytes) => Helpers.humanFileSize(bytes);
const usedOf = (used, total) => t('resourcesPage.usedOf', { used: size(used), total: size(total) });
const parts = ({ memory, process }) => [
  {
    key: 'memory',
    icon: 'server',
    title: t('usagePage.server'),
    detail: usedOf(memory.usedBytes, memory.totalBytes),
    fact: { label: t('usagePage.swap'), value: memory.swapBytes === null ? '–' : size(memory.swapBytes) },
  },
  {
    key: 'appMemory',
    icon: 'cube',
    title: t('usagePage.app'),
    detail: usedOf(process.usedBytes, memory.totalBytes),
    fact: { label: t('usagePage.external'), value: size(process.externalBytes) },
  },
  {
    key: 'heap',
    icon: 'memory',
    title: t('usagePage.heap'),
    detail: usedOf(process.heapUsedBytes, process.heapLimitBytes),
    fact: { label: t('usagePage.reserved'), value: size(process.heapTotalBytes) },
  },
];
</script>

<template>
  <AppUsageBoard
    name="memory"
    measure="memory"
    words="memoryPage"
    icon="memory"
    :title="t('memoryPage.title')"
    :description="t('memoryPage.description')"
    :parts="parts"
  />
</template>
