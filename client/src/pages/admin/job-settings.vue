<script setup>
/******************************************************************/
/*                                                                */
/*  Settings > System > Jobs : how the jobs run, and the folders  */
/*  of what they run, in tabs (AppEnvSettings).                   */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>
<template>
  <AppEnvSettings
    page="jobs"
    :title="t('nav.jobs')"
    icon="history"
    :description="t('settings.settingsPage.jobsDescription')"
  />
</template>
