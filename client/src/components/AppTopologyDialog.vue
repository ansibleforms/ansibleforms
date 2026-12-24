<script setup>
/******************************************************************/
/*                                                                */
/*  What is known of a card of the Topology page's graph          */
/*  (AppTopology), clicked : a runner, a builder or a controller  */
/*  node, as facts, with the whole reason when it is not          */
/*  connected, and a button to its page. Over the graph's full    */
/*  screen too : Esc closes the dialog first. One waiting for     */
/*  approval is reviewed at once (AppRunnerApproval), by who may. */
/*                                                                */
/*  @props:                                                       */
/*      runner: Object - the runner or builder, as the api gives  */
/*             it                                                 */
/*      list: String - its list's address : runners or builders   */
/*      node: Object - or the controller node                     */
/*      card: Object - its card (name, stateLabel, tone)          */
/*      type: String - what it is : a runner's product, a node's  */
/*             role                                               */
/*      count: Number - the runners and builders connected to the */
/*             node, and the jobs they run (running)              */
/*  @emits:                                                       */
/*      close                                                     */
/*      decided: one waiting approved or rejected                 */
/*      changed (id): asked again, or turned on or off : to be    */
/*             read again                                         */
/*                                                                */
/******************************************************************/
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import Helpers from '@/lib/Helpers';
import { timeAgo } from '@/lib/timeAgo';
import { mayOpen } from '@/lib/routePermission';
import { useAppStore } from '@/stores/app';

const props = defineProps({
  runner: { type: Object, default: null },
  list: { type: String, default: 'runners' },
  node: { type: Object, default: null },
  card: { type: Object, required: true },
  type: { type: String, default: '' },
  count: { type: Number, default: 0 },
  running: { type: Number, default: 0 },
});
const emit = defineEmits(['close', 'decided', 'changed']);
const { t, locale } = useI18n();
const store = useAppStore();

// who may approve it, turn it on or off : as on its list
const canChange = computed(() =>
  props.list === 'builders'
    ? !!store.profile?.options?.manageBuilders && mayOpen('/settings/builders', store.profile?.options)
    : store.isAdmin,
);
// waiting for approval : its review, for who may decide as on its list ; as that dialog reads it
const waiting = computed(() => {
  const r = props.runner;
  if (r?.state !== 'pending' || !canChange.value) return null;
  return { id: r.id, name: r.name, pending_info: r.pendingInfo, pending_since: r.pendingSince };
});
const router = useRouter();
// who sees the observability only : no test, nor a page they may not open
const may = (path) => mayOpen(path, store.profile?.options);

const look = computed(() => {
  if (props.node) return { icon: 'server', open: 'topologyPage.openStatus', to: '/observability/status' };
  const builder = props.list === 'builders';
  return {
    icon: builder ? 'hammer' : 'rocket',
    open: builder ? 'topologyPage.openBuilder' : 'topologyPage.openRunner',
    // one waiting for approval is reviewed on the list
    to: props.runner.state === 'pending' ? `/settings/${props.list}` : `/settings/${props.list}/${props.runner.id}`,
  };
});

// 3 days ago (its date)
const lastSeen = (r) => r.lastSeen && `${timeAgo(r.lastSeen, locale.value)} (${Helpers.formatServerDate(r.lastSeen)})`;

// label and value, a dash for what it has not : the same first ones in the same order whatever the
// card, then its kind's own
const facts = computed(() => {
  const { node, runner: r } = props;
  const running = node ? props.running : r.maxJobs ? `${r.running} / ${r.maxJobs}` : r.running;
  return [
    [t('settings.runners.type'), props.type],
    [t('settings.runners.pendingVersion'), node ? node.version : props.card.version, props.card.older],
    [t('topologyPage.runningJobs'), String(running)],
    [t('topologyPage.node'), node ? node.id : r.node],
    ...(node
      ? [
          [t('topologyPage.runnersConnected'), String(props.count)],
          [t('topologyPage.started'), node.startedAt && Helpers.formatServerDate(node.startedAt)],
        ]
      : [
          ...(r.connection === 'down' || r.state === 'off' ? [[t('topologyPage.lastSeen'), lastSeen(r)]] : []),
          [t('settings.runners.rteMode'), r.mode && t(`settings.runners.rteMode_${r.mode}`)],
          [t('settings.fields.uri'), r.uri],
          [t('settings.fields.description'), r.description],
        ]),
  ];
});

const testing = ref(false);
/** Asks it whether it answers and says so, as its own page ; its card then follows. */
async function test() {
  const { id } = props.runner;
  testing.value = true;
  try {
    const res = await axios.post(`/api/v2/runner/${id}/check`, {});
    toast.success(res.data.result);
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, t('admin.connectionFailed')));
  } finally {
    testing.value = false;
    emit('changed', id);
  }
}

const saving = ref(false);
// the switch : as it is, or as just flipped until the next reading says so too
const enabled = ref(!!props.runner?.enabled);
watch(
  () => props.runner?.enabled,
  (on) => (enabled.value = !!on),
);
/** Turns it on or off at once, as its list's menu : off, it is sent no job. */
async function saveEnabled() {
  const { id, name } = props.runner;
  saving.value = true;
  try {
    await axios.put(`/api/v2/runner/${id}`, { enabled: enabled.value ? 1 : 0 });
    toast.success(t('settings.common.nameUpdated', { name }));
  } catch (err) {
    enabled.value = props.runner.enabled;
    toast.error(Helpers.parseAxiosResponseError(err, t('settings.runners.label')));
  } finally {
    saving.value = false;
    emit('changed', id);
  }
}

/** Opens its page. */
function open() {
  emit('close');
  router.push(look.value.to);
}

// before the full screen under it hears it
function onKey(e) {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  emit('close');
}
onMounted(() => window.addEventListener('keydown', onKey, true));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true));
</script>

<template>
  <Teleport to="body">
    <div class="af-topology-dialog">
      <AppRunnerApproval v-if="waiting" :runner="waiting" @close="emit('close')" @decided="emit('decided')" />
      <BsModal v-else size="lg" :icon="look.icon" @close="emit('close')">
        <template #title>{{ card.name }}</template>
        <template #default>
          <div v-if="runner?.reason" class="af-topology-reason" :class="{ 'af-topology-reason-off': !runner.enabled }">
            {{ runner.reason }}
          </div>
          <dl class="af-review-facts">
            <dt>{{ t('jobs.status') }}</dt>
            <dd><AppStatusPill :label="card.stateLabel" :tone="card.tone" /></dd>
            <!-- on or off, at once ; one of the config seed is changed there : said on hover -->
            <template v-if="runner && runner.state !== 'pending'">
              <dt>{{ t('settings.common.enabled') }}</dt>
              <dd :title="runner.managed ? t('settings.common.seedManagedField') : null">
                <BsSwitch
                  v-model="enabled"
                  class="mb-0 af-topology-switch"
                  :disabled="saving || runner.managed || !canChange"
                  :aria-label="t('settings.common.enabled')"
                  @change="saveEnabled()"
                />
              </dd>
            </template>
            <template v-for="[label, value, warning] in facts" :key="label">
              <dt>{{ label }}</dt>
              <dd>
                <span v-if="warning" class="af-topology-older" role="img" :aria-label="warning" :title="warning"
                  ><FaIcon icon="triangle-exclamation" /></span
                >{{ value || '–' }}
              </dd>
            </template>
          </dl>
        </template>
        <template #footer>
          <BsButton
            v-if="runner && runner.state !== 'pending' && may(look.to)"
            icon="plug"
            :disabled="testing"
            @click="test()"
            >{{ t('settings.common.testConnection') }}</BsButton
          >
          <BsButton v-if="may(look.to)" icon="arrow-right" @click="open()">{{ t(look.open) }}</BsButton>
        </template>
      </BsModal>
    </div>
  </Teleport>
</template>

<style scoped>
/* on its label's line, the word beside it as the other values */
.af-topology-switch {
  min-height: 0;
}
/* over the graph's full screen (styles/graphPanel.scss, 1056), as a workflow node's output */
.af-topology-dialog :deep(.modal) {
  z-index: 1062;
}
.af-topology-dialog :deep(.modal-backdrop) {
  z-index: 1061;
}
/* why it is not connected, set apart : red on its left edge, as a review's question is orange */
.af-topology-reason {
  margin-bottom: 0.75rem;
  padding: 0.75rem 1rem;
  border-left: 3px solid var(--bs-danger);
  border-radius: 0.375rem;
  background: color-mix(in srgb, var(--bs-danger) 8%, transparent);
  overflow-wrap: anywhere;
}
/* turned off : no problem, only said */
.af-topology-reason-off {
  border-left-color: var(--bs-secondary);
  background: var(--bs-tertiary-bg);
}
</style>
