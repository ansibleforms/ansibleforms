<script setup>
/******************************************************************/
/*                                                                */
/*  Settings > Access > Delegations : every approval delegation   */
/*  (models/approvalDelegation.model.js on the server), a user    */
/*  away handing their approvals to another, from a first day to  */
/*  a last one. A delegation has no page of its own : New and     */
/*  Edit open the dialog (config/settings.js : delegations).      */
/*                                                                */
/******************************************************************/
import { ref, computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import Profile from '@/lib/Profile';
import getSettings from '@/config/settings';

const { t } = useI18n();
const settings = computed(() => getSettings(t));
const authenticated = ref(false);

onMounted(async () => {
  authenticated.value = !!(await Profile.load());
});
</script>
<template>
  <AppSettingsPage>
    <AppAdminMulti v-if="authenticated" :apiVersion="2" :settings="settings.delegations" />
  </AppSettingsPage>
</template>
<route lang="yaml">
meta:
  layout: settings
</route>
