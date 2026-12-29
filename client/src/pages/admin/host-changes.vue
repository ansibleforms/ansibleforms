<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Insights > Host changes : what the jobs of    */
/*  the last days changed on each host, who ran them and who      */
/*  approved them (AppHostTasks).                                 */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const approvedBy = computed(() => [
  { key: 'approvers', label: t('hostChangesPage.approvedBy'), value: (c) => c.approvers.join(', ') },
]);
const parts = computed(() => [{ key: 'changed', label: t('hostChangesPage.changes'), tone: 'blue' }]);
</script>

<template>
  <AppHostTasks
    name="host-changes"
    icon="server"
    words="hostChangesPage"
    :countLabel="t('hostChangesPage.changes')"
    list="changes"
    :parts="parts"
    :partOf="() => 'changed'"
    :afterUser="approvedBy"
  />
</template>
