<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Overview > Topology : the controller nodes, the    */
/*  runners and the builders as a graph (AppTopology), and how    */
/*  each one is connected. Read again every few seconds while the */
/*  page is seen, and at once when a runner changes. Add builder  */
/*  and Add runner open their lists' own dialogs over the page.   */
/*                                                                */
/******************************************************************/
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { toast } from 'vue-sonner';
import axios from 'axios';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';
import getSettings, { BUILDERS_PATH } from '@/config/settings';
import { addButtonLabel } from '@/lib/addLabel';
import { rememberListRows } from '@/lib/listSkeleton';
import { useLiveEvent } from '@/composables/useLiveEvent';
import { useAppStore } from '@/stores/app';
import { mayOpen } from '@/lib/routePermission';

const { t, te, locale } = useI18n();
const store = useAppStore();

const authenticated = ref(false);
const topology = ref(null);

// ─── reading ──────────────────────────────────────────────────────────────────

// again after this long ; sooner while a runner's first answer is awaited
const READ_MS = 10000;
const CHECKING_MS = 2000;
let timer = null;
let gone = false;
// a failure is said once, not at each reading until the server answers again ; Refresh always says it
let failed = false;
// each reading its number : only the last one asked for is shown
let asked = 0;
/**
 * Reads the topology, and again after a while. Nothing is read while the page is in a hidden tab.
 *
 * Args:
 *   fresh (boolean|number): every runner is asked again first (Refresh), or the one of this id (Test
 *     connection) ; else what each last answered.
 */
async function load(fresh = false) {
  clearTimeout(timer);
  const mine = ++asked;
  if (!document.hidden) {
    try {
      const res = await axios.get('/api/v2/system/topology', { params: fresh ? { fresh } : {} });
      if (mine !== asked || gone) return;
      topology.value = res.data.result ?? res.data;
      failed = false;
      // its grey cards the next time : as many as now
      for (const key of ['builders', 'controllers', 'runners']) {
        rememberListRows(`topology/${key}`, topology.value[key].length, topology.value[key].length);
      }
    } catch (err) {
      if (mine !== asked || gone) return;
      if (fresh || !failed) toast.error(Helpers.parseAxiosResponseError(err, t('topologyPage.failedLoad')));
      failed = true;
    }
  }
  if (gone || mine !== asked) return;
  const checking = topology.value?.runners.some((r) => r.connection === 'checking');
  timer = setTimeout(() => load(), checking ? CHECKING_MS : READ_MS);
}
onMounted(async () => {
  authenticated.value = !!(await Profile.load());
  if (authenticated.value && !gone) await load();
});
onBeforeUnmount(() => {
  gone = true;
  clearTimeout(timer);
});
// a runner connected, lost, approved or changed : read at once
useLiveEvent('runners', () => authenticated.value && load());
// a job started or ended : the line of its runner moves, or no longer
useLiveEvent('jobs', () => authenticated.value && load());

// ─── adding one : the dialogs of their lists, for who may add there ────────────
const settings = computed(() => getSettings(t));
const addLabel = (list) => addButtonLabel({ t, te, locale: locale.value }, settings.value[list]);
// a builder : manageBuilders, with the access to its list (who sees the observability only has none)
const canAddBuilder = computed(
  () => !!store.profile?.options?.manageBuilders && mayOpen(BUILDERS_PATH, store.profile?.options),
);
const newBuilder = ref(null);
const newRunner = ref(null);

// ─── the search ───────────────────────────────────────────────────────────────
const filter = ref('');
const query = computed(() => filter.value.trim());
</script>

<template>
  <!-- the dialogs only, over the page -->
  <div v-if="authenticated" class="af-nested-dialogs">
    <AppAdminMulti
      v-if="canAddBuilder"
      ref="newBuilder"
      dialogOnly
      canCreateChoices
      :apiVersion="2"
      :settings="settings.builders"
      @created="load()"
    />
    <AppAdminMulti
      v-if="store.isAdmin"
      ref="newRunner"
      dialogOnly
      canCreateChoices
      :apiVersion="2"
      :settings="settings.runners"
      @created="load()"
    />
  </div>
  <AppSettingsPage fill>
    <AppSettings
      v-if="authenticated"
      icon="sitemap"
      :title="t('topologyPage.title')"
      :description="t('topologyPage.description')"
      bare
    >
      <template #headerActions>
        <BsSearch v-model="filter" />
      </template>
      <template #actions>
        <BsButton v-if="canAddBuilder" icon="plus" @click="newBuilder?.newItem()">{{ addLabel('builders') }}</BsButton>
        <BsButton v-if="store.isAdmin" icon="plus" @click="newRunner?.newItem()">{{ addLabel('runners') }}</BsButton>
        <AppRefreshButton :action="() => load(true)" :label="t('health.refresh')" />
      </template>
      <AppSkeleton v-if="!topology" shape="topology" />
      <AppTopology v-else :topology="topology" :query="query" @changed="(id) => load(id)" />
    </AppSettings>
  </AppSettingsPage>
</template>
