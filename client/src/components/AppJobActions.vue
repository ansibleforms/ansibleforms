<script setup>
/******************************************************************/
/*                                                                */
/*  A job's buttons : the title line of a job's page              */
/*                                                                */
/*  Relaunch (a split button when the job offers a second choice, */
/*  its failed hosts or its failed node), Pause, Resume, Abort,   */
/*  Delete and the review of an approval, each shown by the rules */
/*  of lib/jobActions.js from the job and the signed-in user      */
/*  (store.profile, the token's own user from the first frame).   */
/*                                                                */
/*  Drawn by the job's page (pages/jobs.vue), which acts on the   */
/*  events, and by the start-up screen (AppLoadingScreen) once    */
/*  its light read of the job answered : the same buttons, inert  */
/*  there (nothing to act with before the app has started), so    */
/*  the page takes its place without a button coming or going.    */
/*                                                                */
/*  @props:                                                       */
/*      job: Object - the job, as GET /api/v2/job/:id sends it    */
/*            (its output not needed)                             */
/*      relaunchReady: Boolean - its relaunch choices are read : */
/*            Relaunch shows only then, so the button and its    */
/*            caret come together                                 */
/*      relaunchMenu: Array - the Relaunch menu's entries         */
/*            (lib/relaunchMenu.js relaunchActions) ; none, the   */
/*            plain Relaunch button                               */
/*      inert: Boolean - drawn as usual but not usable (the       */
/*            start-up screen) : no pointer, no focus             */
/*                                                                */
/*  @emits:                                                       */
/*      relaunch(scope) - Relaunch, or one of its menu's choices  */
/*            ('all', 'failedHosts', 'failedNode')                */
/*      pause(id), resume(id), abort(id), delete(id)              */
/*      review(id) - the review of a job waiting for approval     */
/*            (Approve or Reject)                                 */
/*                                                                */
/******************************************************************/

import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAppStore } from '@/stores/app';
import { pauseOffered } from '@/lib/jobPause';
import { mayDecide } from '@/lib/jobNotifications';
import { canManageJob, canDeleteJob, canRelaunchJob, canResumeJob, canAbortJob } from '@/lib/jobActions';

// INIT

const { t } = useI18n();
const store = useAppStore();

// PROPS & EMITS

const props = defineProps({
  job: { type: Object, required: true },
  relaunchReady: { type: Boolean, default: false },
  relaunchMenu: { type: Array, default: () => [] },
  inert: { type: Boolean, default: false },
});

const emit = defineEmits(['relaunch', 'pause', 'resume', 'abort', 'delete', 'review']);

// ------------------------------------------------------------------
// which buttons show : the job and the signed-in user (lib/jobActions.js)
// ------------------------------------------------------------------
const profile = computed(() => store.profile);
const admin = computed(() => store.isAdmin);
// Relaunch : an ended job this user may relaunch, once its choices are read
// why Relaunch is off : the form turns it off, or the form is gone (removed, or out of the roles)
const relaunchOffHint = computed(() =>
  props.job?.relaunch_off === 'gone' ? t('jobs.relaunchNoForm') : t('jobs.relaunchOff'),
);
const showRelaunch = computed(() => props.relaunchReady && canRelaunchJob(props.job, profile.value, admin.value));
// Pause : a running workflow or playbook that can pause, left of Abort, as in its bar
const showPause = computed(() => pauseOffered(props.job) && canManageJob(props.job, profile.value, admin.value));
const showResume = computed(() => canResumeJob(props.job, profile.value, admin.value));
const showAbort = computed(() => canAbortJob(props.job, profile.value, admin.value));
const showDelete = computed(() => canDeleteJob(props.job, profile.value, admin.value));
// the review : a job waiting for an approval this user may decide on (lib/jobNotifications.js)
const showReview = computed(() => props.job.status == 'approve' && mayDecide(props.job, profile.value));
</script>

<template>
  <!-- inert : the native attribute (no click, no focus, no hover), the buttons' look unchanged -->
  <div class="d-flex justify-content-end align-items-center gap-2" :inert="props.inert || undefined">
    <template v-if="showRelaunch">
      <!-- a job whose form does not let it be relaunched (allowRelaunch: false, the server's
           relaunchable) : shown, disabled, why said on hover (on a wrapper : a disabled button
           takes no hover) -->
      <span v-if="props.job.relaunchable === false" class="d-inline-block" :title="relaunchOffHint">
        <BsButton icon="redo" cssClass="text-nowrap" disabled>{{ t('jobs.relaunchJob') }}</BsButton>
      </span>
      <!-- a second choice (the failed hosts) : the split button the form's Submit is, its main part
           a full relaunch ; none : the plain Relaunch button -->
      <!-- outline-primary : the plain Relaunch's look (BsButton), only a caret more -->
      <BsDropdownButton
        v-else-if="props.relaunchMenu.length"
        colorClass="outline-primary"
        icon="redo"
        :label="t('jobs.relaunchJob')"
        cssClass="text-nowrap"
        :actions="props.relaunchMenu"
        :fullWidth="false"
        :menuEnd="true"
        @click="emit('relaunch', 'all')"
        @action="(scope) => emit('relaunch', scope)"
      />
      <BsButton v-else icon="redo" cssClass="text-nowrap" @click="emit('relaunch', 'all')">{{
        t('jobs.relaunchJob')
      }}</BsButton>
    </template>
    <BsButton v-if="showPause" icon="pause" cssClass="text-nowrap" @click="emit('pause', props.job.id)">{{
      t('jobs.pauseJob')
    }}</BsButton>
    <BsButton v-if="showResume" icon="play" cssClass="text-nowrap" @click="emit('resume', props.job.id)">{{
      t('jobs.resumeJob')
    }}</BsButton>
    <BsButton v-if="showAbort" icon="ban" cssClass="text-nowrap" @click="emit('abort', props.job.id)">{{
      t('jobs.abortJob')
    }}</BsButton>
    <BsButton v-if="showDelete" icon="trash-alt" cssClass="text-nowrap" @click="emit('delete', props.job.id)">{{
      t('jobs.deleteJob')
    }}</BsButton>
    <BsButton v-if="showReview" icon="clipboard-check" cssClass="text-nowrap" @click="emit('review', props.job.id)">{{
      t('jobs.reviewApproval')
    }}</BsButton>
  </div>
</template>
