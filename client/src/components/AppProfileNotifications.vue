<script setup>
/******************************************************************/
/*                                                                */
/*  The profile's Notifications view : the desktop notifications  */
/*  of this browser (lib/jobNotifications.js), and which jobs     */
/*  raise one.                                                    */
/*    Desktop notifications : on or off ; the browser asks the    */
/*      first time, and a site it blocks or a plain http address  */
/*      says so under the switch.                                 */
/*    Jobs I launched end, Jobs waiting for my approval, Only     */
/*      failed jobs, Jobs I planned : the kinds, kept in this     */
/*      browser too, read only while the notifications are off.  */
/*  What is picked is a draft until Save (the page's button), as  */
/*  on Preferences ; leaving with a change unsaved asks first.    */
/*                                                                */
/*  @expose save - applies and keeps the draft                    */
/*  @expose dirty - whether the draft differs from what is kept   */
/*                                                                */
/******************************************************************/
import { ref, computed } from 'vue';
import { onBeforeRouteUpdate } from 'vue-router';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import BsSwitch from '@/components/BsSwitch.vue';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { askToLeave } from '@/lib/unsavedPrompt';
import {
  notificationsSupported,
  notificationPermission,
  notificationsActive,
  turnNotificationsOn,
  turnNotificationsOff,
  notificationKinds,
  saveNotificationKinds,
} from '@/lib/jobNotifications';

const { t } = useI18n();

// ─── what is kept, and the draft ──────────────────────────────────────────────
// the browser can show them here (a secure address, the API there) ; it blocks them for this site
const canNotify = notificationsSupported();
const blocked = ref(notificationPermission() === 'denied');

// the kinds, in the order the view shows them : each its key (lib/jobNotifications.js
// DEFAULT_KINDS), its label and its help (profilePage.notify<Kind>)
const KINDS = [
  { key: 'ended', label: 'profilePage.notifyEnded', help: 'profilePage.notifyEndedHint', icon: 'flag-checkered' },
  { key: 'approve', label: 'profilePage.notifyApprove', help: 'profilePage.notifyApproveHint', icon: 'thumbs-up' },
  {
    key: 'failedOnly',
    label: 'profilePage.notifyFailedOnly',
    help: 'profilePage.notifyFailedOnlyHint',
    icon: 'circle-xmark',
  },
  { key: 'planned', label: 'profilePage.notifyPlanned', help: 'profilePage.notifyPlannedHint', icon: 'clock' },
];

/**
 * What is kept in this browser now : the notifications on (and allowed), and their kinds.
 *
 * Returns:
 *   object: { on, ended, approve, failedOnly, planned }.
 */
function kept() {
  return { on: notificationsActive(), ...notificationKinds() };
}
const props = defineProps({
  // a word typed in the title line's search : the switches whose label or help has it
  search: { type: String, default: '' },
});
const draft = ref(kept());
const saved = ref(kept());
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(saved.value));

// the line under the main switch : why it cannot be turned on, else what it does
const mainHelp = computed(() =>
  !canNotify
    ? t('profilePage.notificationsUnsupported')
    : blocked.value
      ? t('profilePage.notificationsBlocked')
      : t('profilePage.notificationsHint'),
);

/**
 * Applies the draft : the kinds kept, then the notifications turned on (the browser asks the
 * first time ; refused, they stay off and the switch says why) or off.
 *
 * Returns:
 *   Promise<boolean>: true once kept.
 */
async function save() {
  const d = draft.value;
  saveNotificationKinds(d);
  if (d.on !== saved.value.on) {
    if (d.on) {
      const answer = await turnNotificationsOn();
      blocked.value = answer === 'denied';
    } else {
      turnNotificationsOff();
    }
  }
  draft.value = kept();
  saved.value = kept();
  toast.success(t('profilePage.notificationsSaved'));
  return true;
}
useUnsavedGuard(dirty, save);
// another view of the profile is the same page to the router : asked there too
onBeforeRouteUpdate((to, from) => {
  if (from.params.view !== 'notifications' || to.params.view === 'notifications' || !dirty.value) return true;
  return askToLeave(save, () => dirty.value);
});

// the switches of which jobs notify : none while desktop notifications are off, so the view
// shows only the one switch that matters then
const shownKinds = computed(() => (draft.value.on ? KINDS.filter((k) => matches(t(k.label), t(k.help))) : []));
// the search : a switch shows when its label or its help has the word typed
const query = computed(() => props.search.trim().toLowerCase());
const matches = (...texts) =>
  !query.value ||
  texts.some((x) =>
    String(x ?? '')
      .toLowerCase()
      .includes(query.value),
  );
const mainShown = computed(() => matches(t('profilePage.notifications'), mainHelp.value));

defineExpose({ save, dirty });
</script>

<template>
  <div class="af-field">
    <template v-if="mainShown">
      <label class="form-label fw-bold d-block" for="af-job-notifications">{{ t('profilePage.notifications') }}</label>
      <BsSwitch
        id="af-job-notifications"
        :model-value="draft.on"
        :disabled="!canNotify"
        @change="draft.on = $event.target.checked"
        class="mb-0"
      />
      <div class="form-text">{{ mainHelp }}</div>
    </template>

    <!-- which jobs notify : shown only once desktop notifications are on -->
    <!-- which jobs notify : indented under the main switch, a line at their left joining them to it -->
    <div v-if="shownKinds.length" class="af-radio-nested" :class="{ 'mt-3': mainShown }">
      <div v-for="(kind, i) in shownKinds" :key="kind.key" :class="{ 'mt-3': i > 0 }">
        <label class="form-label fw-bold d-block" :for="`af-notify-${kind.key}`">{{ t(kind.label) }}</label>
        <BsSwitch
          :id="`af-notify-${kind.key}`"
          :model-value="draft[kind.key]"
          :disabled="!canNotify"
          @change="draft[kind.key] = $event.target.checked"
          class="mb-0"
        />
        <div class="form-text">{{ t(kind.help) }}</div>
      </div>
    </div>
    <div v-if="!mainShown && !shownKinds.length" class="text-body-secondary fst-italic">
      {{ t('settings.settingsPage.searchNone') }}
    </div>
  </div>
</template>
