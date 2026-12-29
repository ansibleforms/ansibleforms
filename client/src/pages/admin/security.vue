<script setup>
/******************************************************************/
/*                                                                */
/*  Settings > System > Security : what keeps the instance safe,  */
/*  in tabs (AppEnvSettings).                                     */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>
<template>
  <AppEnvSettings
    page="security"
    :title="t('sidebar.security')"
    icon="shield-halved"
    :description="t('settings.settingsPage.securityDescription')"
  />
</template>
