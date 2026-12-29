<script setup>
/******************************************************************/
/*                                                                */
/*  Settings > System > General : how the server runs, in tabs    */
/*  (AppEnvSettings).                                             */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>
<template>
  <AppEnvSettings
    page="general"
    :title="t('sidebar.ansibleForms')"
    icon="toolbox"
    :description="t('settings.settingsPage.description')"
  />
</template>
