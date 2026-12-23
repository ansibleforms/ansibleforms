<script setup>
/******************************************************************/
/*                                                                */
/*  The trace collectors' list (Connections > Tracing) : where    */
/*  each job's OpenTelemetry trace is sent, each collector        */
/*  enabled or not (config/settings.js tracing). The one of the   */
/*  environment is among them, read only. A row opens its page    */
/*  (trace-collector.vue) ; Test connection sends a test trace.   */
/*                                                                */
/******************************************************************/
import Profile from '@/lib/Profile';
import getSettings from '@/config/settings';
import { useI18n } from 'vue-i18n';
import { useConnectionTest } from '@/composables/useConnectionTest';

const { t } = useI18n();
const settings = computed(() => getSettings(t).tracing);
const authenticated = ref(false);
// Test connection, from a row's menu
const { tests, test } = useConnectionTest((item) => `/api/v2/tracecollector/${item.id}/check`);

onMounted(async () => {
  authenticated.value = !!(await Profile.load());
});
</script>
<template>
  <AppSettingsPage>
    <AppAdminMulti v-if="authenticated" apiVersion="2" :settings="settings" @test="test" :busyItems="tests" />
  </AppSettingsPage>
</template>
