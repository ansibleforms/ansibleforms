<script setup>
/******************************************************************/
/*                                                                */
/*  The profile's Notifications view : the desktop notifications  */
/*  of this browser (lib/jobNotifications.js), and which jobs     */
/*  raise one.                                                    */
/*    Desktop notifications : on or off ; the browser asks the    */
/*      first time, and a site it blocks or a plain http address  */
/*      says so under the switch.                                 */
/*    Jobs end, Jobs fail, Scheduled jobs end : each Off, My      */
/*      jobs or Anyone's jobs (Anyone's for who sees every job) ; */
/*      Jobs waiting for my approval : on or off. Kept in this    */
/*      browser too, shown once the notifications are on.         */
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
import { useAppStore } from '@/stores/app';
import { seesAllJobs } from '@/lib/jobActions';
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

// the events told for whose jobs, in the order the view shows them : each its key
// (lib/jobNotifications.js DEFAULT_KINDS), its label and its help (profilePage.notify<Kind>),
// and the labels of its choices (profilePage.scope<Choice>, a scheduled job's of its own)
const SCOPED = [
  { key: 'ended', label: 'profilePage.notifyEnded', help: 'profilePage.notifyEndedHint', choices: 'jobs' },
  { key: 'failed', label: 'profilePage.notifyFailed', help: 'profilePage.notifyFailedHint', choices: 'jobs' },
  {
    key: 'scheduled',
    label: 'profilePage.notifyScheduled',
    help: 'profilePage.notifyScheduledHint',
    choices: 'schedules',
  },
];
// the approvals : a switch, about the user always
const APPROVE = { key: 'approve', label: 'profilePage.notifyApprove', help: 'profilePage.notifyApproveHint' };

// a choice's label and grey words : Off, then the user's own, then anyone's
const CHOICES = {
  jobs: [
    { value: 'off', label: 'profilePage.scopeOff' },
    { value: 'mine', label: 'profilePage.scopeMine', hint: 'profilePage.scopeMineHint' },
    { value: 'all', label: 'profilePage.scopeAll', hint: 'profilePage.scopeAllHint' },
  ],
  schedules: [
    { value: 'off', label: 'profilePage.scopeOff' },
    { value: 'mine', label: 'profilePage.scopeMineScheduled', hint: 'profilePage.scopeMineScheduledHint' },
    { value: 'all', label: 'profilePage.scopeAllScheduled', hint: 'profilePage.scopeAllScheduledHint' },
  ],
};

// anyone's jobs : offered only to who sees every user's jobs ; a choice of them kept from a role
// since taken away shows as the user's own, which is how it is told
const store = useAppStore();
const seesAll = computed(() => seesAllJobs(store.profile, store.isAdmin));

/**
 * What is kept in this browser now : the notifications on (and allowed), and their kinds.
 *
 * Returns:
 *   object: { on, ended, failed, scheduled, approve }.
 */
function kept() {
  const kinds = notificationKinds();
  if (!seesAll.value) for (const k of SCOPED) if (kinds[k.key] === 'all') kinds[k.key] = 'mine';
  return { on: notificationsActive(), ...kinds };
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

// the choices of which jobs notify : none while desktop notifications are off, so the view shows
// only the one switch that matters then ; searched by their labels, help and choices
const choicesOf = (kind) => CHOICES[kind.choices].filter((c) => c.value !== 'all' || seesAll.value);
const shownScoped = computed(() =>
  draft.value.on
    ? SCOPED.filter((k) =>
        matches(t(k.label), t(k.help), ...choicesOf(k).flatMap((c) => [t(c.label), c.hint ? t(c.hint) : ''])),
      )
    : [],
);
const approveShown = computed(() => draft.value.on && matches(t(APPROVE.label), t(APPROVE.help)));
const anyKindShown = computed(() => shownScoped.value.length > 0 || approveShown.value);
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
  <!-- the help lines take the card's width (af-field-help-wide), each on one line -->
  <div class="af-field af-field-help-wide">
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

    <!-- which jobs notify : shown only once desktop notifications are on, indented under the
         main switch, a line at their left joining them to it -->
    <div v-if="anyKindShown" class="af-radio-nested" :class="{ 'mt-3': mainShown }">
      <!-- each event : Off, the user's jobs, anyone's ; each choice its label and grey words on
           one line, the labels one width so the words line up -->
      <div
        v-for="(kind, i) in shownScoped"
        :key="kind.key"
        :class="{ 'mt-3': i > 0 }"
        role="radiogroup"
        :aria-label="t(kind.label)"
      >
        <div class="form-label fw-bold">{{ t(kind.label) }}</div>
        <div v-for="choice in choicesOf(kind)" :key="choice.value" class="form-check af-short-check">
          <input
            :id="`af-notify-${kind.key}-${choice.value}`"
            v-model="draft[kind.key]"
            class="form-check-input"
            type="radio"
            :name="`af-notify-${kind.key}`"
            :value="choice.value"
            :disabled="!canNotify"
          />
          <label class="form-check-label" :for="`af-notify-${kind.key}-${choice.value}`">
            <span class="af-short-label">{{ t(choice.label) }}</span>
            <span v-if="choice.hint" class="text-body-secondary small">{{ t(choice.hint) }}</span>
          </label>
        </div>
        <div class="form-text mt-0">{{ t(kind.help) }}</div>
      </div>
      <!-- the approvals : always the user's, a switch -->
      <div v-if="approveShown" :class="{ 'mt-3': shownScoped.length > 0 }">
        <label class="form-label fw-bold d-block" :for="`af-notify-${APPROVE.key}`">{{ t(APPROVE.label) }}</label>
        <BsSwitch
          :id="`af-notify-${APPROVE.key}`"
          :model-value="draft.approve"
          :disabled="!canNotify"
          @change="draft.approve = $event.target.checked"
          class="mb-0"
        />
        <div class="form-text">{{ t(APPROVE.help) }}</div>
      </div>
    </div>
    <div v-if="!mainShown && !anyKindShown" class="text-body-secondary fst-italic">
      {{ t('settings.settingsPage.searchNone') }}
    </div>
  </div>
</template>
