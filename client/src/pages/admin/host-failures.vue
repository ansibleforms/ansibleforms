<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Insights > Host failures : what failed on     */
/*  each host in the jobs of the last days, and why, a host not   */
/*  reached too (AppHostTasks). What a playbook ignored or        */
/*  rescued is no failure.                                        */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const error = computed(() => [
  {
    key: 'error',
    label: t('hostFailuresPage.error'),
    // the same reason of several tasks, once
    value: (f) => [...new Set(f.tasks.map((task) => task.error).filter(Boolean))].join(', '),
  },
]);
const parts = computed(() => [
  { key: 'failed', label: t('statisticsPage.failed'), tone: 'red' },
  { key: 'unreachable', label: t('hostFailuresPage.unreachable'), tone: 'orange' },
]);
</script>

<template>
  <AppHostTasks
    name="host-failures"
    icon="circle-xmark"
    words="hostFailuresPage"
    :countLabel="t('hostFailuresPage.failures')"
    list="failures"
    better="down"
    :parts="parts"
    :partOf="(task) => (task.unreachable ? 'unreachable' : 'failed')"
    :afterTasks="error"
  />
</template>
