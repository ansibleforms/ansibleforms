<script setup>
/******************************************************************/
/*                                                                */
/*  A trace collector's page (/settings/tracing/<id>), opened     */
/*  from the collectors' list (Connections > Tracing) : its       */
/*  fields in tabs, the tab kept in the url -                     */
/*    Details     its name, what it is, its address, the name its */
/*                traces are listed under, the share of the jobs  */
/*                it gets, and whether it is on                   */
/*    Credentials the credential of type tracing its token comes  */
/*                from (Add credential in the title row)          */
/*  Test connection (a test trace, as saved), Delete and Save top */
/*  right. The environment's collector (/settings/tracing/        */
/*  environment) is read only : it can only be tested.            */
/*                                                                */
/******************************************************************/
import { ref, computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';
import getSettings, { TRACING_PATH, enabledToggle } from '@/config/settings';
import { useConnectionTest } from '@/composables/useConnectionTest';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const authenticated = ref(false);

// ─── the collector ────────────────────────────────────────────────────────────
const collectorId = computed(() => String(route.params.id || ''));
// its fields and actions (config/settings.js tracing), on its record
const settings = computed(() => {
  const list = getSettings(t).tracing;
  return {
    ...list,
    type: `tracecollector/${collectorId.value}`,
    recordTitle: 'name',
    parentCrumbs: [{ title: t('sidebar.tracing'), icon: 'bars-staggered', to: TRACING_PATH }],
    // its Enabled at the end of its Details (enabledToggle), written by Save as its other fields
    fields: [...list.fields.filter((f) => !f.noInput), enabledToggle(t, t('settings.tracing.enabledHelp'))],
    wideTabs: ['details', 'credential'],
    togglesLast: true,
    // the environment's : where it is changed, instead of the config seed's words
    managedNotice: collectorId.value === 'environment' ? t('settings.tracing.environmentNotice') : null,
    // the list's Enable and Disable act at once : here its switch waits for Save
    actions: list.actions.filter((a) => !['edit', 'enable', 'disable'].includes(a.name)),
  };
});

const tabs = computed(() => [
  { key: 'details', label: t('settings.common.tabDetails'), icon: 'sliders' },
  { key: 'credential', label: t('settings.runners.stepAuth'), icon: 'key' },
]);

// ─── actions ──────────────────────────────────────────────────────────────────
// Test connection : a test trace to it, as saved
const { test } = useConnectionTest(() => `/api/v2/tracecollector/${encodeURIComponent(collectorId.value)}/check`);

// Delete asks first
const deleting = ref(null);
// the form (AppAdminSingle), told to forget its changes once the collector is deleted
const single = ref(null);
/**
 * Deletes the collector (its credential stays), then goes back to the list.
 */
async function deleteCollector() {
  const name = deleting.value?.name;
  deleting.value = null;
  try {
    await axios.delete(`/api/v2/tracecollector/${encodeURIComponent(collectorId.value)}`);
    // gone : its form has nothing left to save, so leaving does not offer to save it
    single.value?.forget();
    toast.success(t('settings.common.nameDeleted', { name }));
    router.push(TRACING_PATH);
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err));
  }
}

onMounted(async () => {
  authenticated.value = !!(await Profile.load());
});
</script>
<template>
  <BsModal v-if="deleting" size="md" @close="deleting = null" icon="trash">
    <template #title> {{ t('common.delete') }} {{ deleting.name }} </template>
    <template #default>
      <p class="mb-0 fs-6 user-select-none">
        <i18n-t keypath="settings.common.deleteConfirm" scope="global">
          <template #name
            ><strong>{{ deleting.name }}</strong></template
          >
        </i18n-t>
      </p>
    </template>
    <template #footer>
      <BsButton icon="trash" @click="deleteCollector()">{{ t('common.delete') }}</BsButton>
    </template>
  </BsModal>
  <AppSettingsPage>
    <AppAdminSingle
      v-if="authenticated"
      ref="single"
      :key="collectorId"
      apiVersion="2"
      :settings="settings"
      :tabs="tabs"
      searchable
      @test="() => test({ id: collectorId })"
      @delete="(item) => (deleting = item)"
    />
  </AppSettingsPage>
</template>
