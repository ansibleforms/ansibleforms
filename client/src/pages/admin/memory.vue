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
// what the figure of now says more : how much of how much, the rest in its tooltip
const details = ({ memory, process }) => ({
  notes: [usedOf(memory.usedBytes, memory.totalBytes)],
  hint: [
    `${t('usagePage.app')}: ${size(process.usedBytes)}`,
    `${t('usagePage.heap')}: ${usedOf(process.heapUsedBytes, process.heapLimitBytes)}`,
    `${t('usagePage.swap')}: ${memory.swapBytes === null ? '–' : size(memory.swapBytes)}`,
  ].join('\n'),
});
</script>

<template>
  <AppUsageBoard
    name="memory"
    measure="memory"
    words="memoryPage"
    icon="memory"
    :title="t('memoryPage.title')"
    :description="t('memoryPage.description')"
    :details="details"
  />
</template>
