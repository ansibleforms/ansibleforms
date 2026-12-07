<script setup>
/******************************************************************/
/*                                                                */
/*  The registries' list (Connections > Registries) : the         */
/*  container registries the execution environments are pushed to   */
/*  and pulled from, each with the credential of type registry it */
/*  signs in with, if any (config/settings.js registries). A row  */
/*  opens its page (registry.vue) ; Test connection tests its     */
/*  login against the registry's API.                             */
/*                                                                */
/******************************************************************/
import Profile from '@/lib/Profile';
import getSettings from '@/config/settings';
import { useI18n } from 'vue-i18n';
import { useConnectionTest } from '@/composables/useConnectionTest';

const { t } = useI18n();
const settings = computed(() => getSettings(t).registries);
const authenticated = ref(false);
// Test connection, from a row's menu : its login against the registry
const { tests, test } = useConnectionTest((item) => `/api/v2/registry/${item.id}/check`);

onMounted(async () => {
  authenticated.value = !!(await Profile.load());
});
</script>
<template>
  <AppSettingsPage>
    <AppAdminMulti v-if="authenticated" apiVersion="2" :settings="settings" @test="test" :busyItems="tests" />
  </AppSettingsPage>
</template>
