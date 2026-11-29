<script setup>
/******************************************************************/
/*                                                                */
/*  A registry's page (/settings/registries/<id>), opened from    */
/*  the registries' list (Connections > Registries) : its fields  */
/*  in tabs, the tab kept in the url -                            */
/*    Details     its name (the one a runtime environment's       */
/*                registry: gives), what it is, its address and   */
/*                whether its certificate is checked ; one kept   */
/*                in a repository : where it comes from           */
/*    Credentials the credential of type registry it signs in     */
/*                with, none for a public registry (Add           */
/*                credential in the title row)                    */
/*    Used by     the runtime environments naming it ; a row      */
/*                opens them in the Designer                      */
/*  Test connection (its login against the registry's API),       */
/*  Delete and Save top right ; the search of the title line      */
/*  narrows every tab at once.                                    */
/*                                                                */
/******************************************************************/
import { ref, computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';
import getSettings, { REGISTRIES_PATH, enabledToggle } from '@/config/settings';
import { registryImageRows } from '@/lib/formUseRows';
import { tableMatches, textsMatch } from '@/lib/recordSearch';
import { repositorySourceFields } from '@/lib/repositoryUsage';
import { useConnectionTest } from '@/composables/useConnectionTest';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const authenticated = ref(false);

// ─── the registry ─────────────────────────────────────────────────────────────
const registryId = computed(() => String(route.params.id || ''));
// its fields and actions (config/settings.js registries), on its record : the list first in the
// title (Registries › ghcr › Used by) ; what it types only, and Test connection and Delete (Edit
// is the list's)
const settings = computed(() => {
  const list = getSettings(t).registries;
  return {
    ...list,
    type: `registry/${registryId.value}`,
    recordTitle: 'name',
    parentCrumbs: [{ title: t('sidebar.registries'), icon: 'warehouse', to: REGISTRIES_PATH }],
    // its Enabled at the end of its Details (enabledToggle), written by Save as its other fields
    fields: [...list.fields.filter((f) => !f.noInput), enabledToggle(t, t('settings.registries.enabledHelp'))],
    // its fields as wide as a database's (40rem), on both tabs of fields
    wideTabs: ['details', 'credential'],
    // TLS check under the address, as the toggles of a record go (AppAdminSingle togglesLast)
    togglesLast: true,
    // the list's Enable and Disable act at once : here its switch waits for Save
    actions: list.actions.filter((a) => !['edit', 'enable', 'disable'].includes(a.name)),
  };
});
// the registry as saved, from the form (AppAdminSingle) : its name and the runtime environments
// naming it, what the Used by tab lists
const registry = ref(null);

// ─── tabs ─────────────────────────────────────────────────────────────────────
const tabs = computed(() => [
  { key: 'details', label: t('settings.common.tabDetails'), icon: 'sliders' },
  // the credential of type registry it signs in with, as a database's page has its own
  { key: 'credential', label: t('settings.runners.stepAuth'), icon: 'key' },
  { key: 'used-by', label: t('settings.linked.usedBy'), icon: 'link', count: usedBy.value.length },
]);

// ─── Used by ──────────────────────────────────────────────────────────────────
// the runtime environments naming it in their registry:, as the server lists them
const usedBy = computed(() => registryImageRows(registry.value));
const usedByColumns = computed(() => [
  // the runtime environment pushed to it
  { key: 'name', label: t('settings.registries.runtimeEnvironment') },
]);

// ─── search ───────────────────────────────────────────────────────────────────
// the word of the title line (AppAdminSingle searchable) : the Used by rows with it match too, and
// the Repository line of one kept in a repository
const search = ref('');
const topMatches = computed(() => ({
  details: repositorySourceFields(t, registry.value || {}).some((f) => textsMatch(search.value, f.slice(1))),
  'used-by': tableMatches(search.value, usedBy.value, usedByColumns.value),
}));

// ─── actions ──────────────────────────────────────────────────────────────────
// Test connection : its login against the registry, as saved
const { test } = useConnectionTest(() => `/api/v2/registry/${encodeURIComponent(registryId.value)}/check`);

// Delete asks first
const deleting = ref(null);
// the form (AppAdminSingle), told to forget its changes once the registry is deleted
const single = ref(null);
/**
 * Deletes the registry (its credential stays), then goes back to the registries. One a runtime
 * environment names is refused by the server, which says which.
 */
async function deleteRegistry() {
  const name = deleting.value?.name;
  deleting.value = null;
  try {
    await axios.delete(`/api/v2/registry/${encodeURIComponent(registryId.value)}`);
    // gone : its form has nothing left to save, so leaving does not offer to save it
    single.value?.forget();
    toast.success(t('settings.common.nameDeleted', { name }));
    router.push(REGISTRIES_PATH);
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
      <BsButton icon="trash" @click="deleteRegistry()">{{ t('common.delete') }}</BsButton>
    </template>
  </BsModal>
  <AppSettingsPage>
    <AppAdminSingle
      v-if="authenticated"
      ref="single"
      :key="registryId"
      apiVersion="2"
      :settings="settings"
      :tabs="tabs"
      searchable
      v-model:search="search"
      :searchTopMatches="topMatches"
      @loaded="(item) => (registry = item)"
      @test="() => test({ id: registryId })"
      @delete="(item) => (deleting = item)"
    >
      <!-- where it comes from : a repository's file ; nothing for one kept in the app only -->
      <template #tab-top-details="{ record, searching, matches }">
        <AppRepositorySource
          v-show="!searching || repositorySourceFields(t, record).some((f) => matches(...f.slice(1)))"
          :record="record"
        />
      </template>
      <!-- Used by : the runtime environments pushed to it -->
      <template #tab-top-used-by="{ active, searching }">
        <!-- only while its tab is shown, or the search covers every tab : its toolbar and pager go
             to the page's, and would show on the other tabs too -->
        <AppLinkedTable
          v-if="active || searching"
          :search="search"
          :exportName="`${registry?.name || registryId}-used-by`"
          :columns="usedByColumns"
          :rows="usedBy"
          rowKey="key"
          :to="(u) => u.to"
          :empty="t('settings.registries.noUse')"
        />
      </template>
    </AppAdminSingle>
  </AppSettingsPage>
</template>
