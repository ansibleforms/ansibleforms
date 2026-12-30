<script setup>
/******************************************************************/
/*                                                                */
/*  The jobs left menu                                            */
/*                                                                */
/*  Shown on the jobs list, the scheduled jobs, the stored jobs   */
/*  and the system tasks pages, so all of them keep the same menu */
/*  (the header's Jobs link covers them all).                     */
/*                                                                */
/*  @props:                                                       */
/*      inPlace: Boolean - the jobs list's own menu : a status    */
/*            filters the list in place (select). Without it, a   */
/*            status opens the jobs list on it.                   */
/*      status: String - the status the list is filtered on       */
/*                                                                */
/*  @emits:                                                       */
/*      select: a status was picked (null : every job)            */
/*                                                                */
/*  Every link carries the role option its page needs, the one    */
/*  its route's beforeEnter guard checks : the menu only shows    */
/*  what the router lets through (tests/sidebar-route-parity).    */
/*                                                                */
/******************************************************************/

import { useI18n } from 'vue-i18n';
import { jobsPath } from '@/lib/jobsPath';
import { computed, watch, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useAppStore } from '@/stores/app';
import { mayOpen } from '@/lib/routePermission';
import {
  jobCounts as jobCountsRef,
  loadJobCounts,
  futureCounts as futureCountsRef,
  loadFutureCounts as readFutureCounts,
} from '@/lib/jobsMenuCounts';
import { useLiveEvent } from '@/composables/useLiveEvent';

// PROPS

const props = defineProps({
  inPlace: { type: Boolean, default: false },
  status: { type: String, default: null },
});
const emit = defineEmits(['select']);

// INIT

const { t } = useI18n();
const router = useRouter();
const route = useRoute();
const store = useAppStore();

const can = (permission) => !!store.profile?.options?.[permission];

// DATA

// how many jobs there are of each status, as the database counts them : those read last in this tab
// (lib/jobsMenuCounts.js) while they are read again ; until read a grey pill in place of each count
// (a 0 would be false)
const jobCounts = jobCountsRef();
const countsKnown = computed(() => jobCounts.value != null);

// the future jobs' counts : the schedules and the stored jobs the user may see, and the app's own
// maintenance tasks for an admin (undefined until read : a grey pill ; null when they could not be
// read : none ; then the count of last time while they are read again)
const futureCounts = futureCountsRef();

// the statuses of the menu, with their names and icons, in the same order and with the
// same icons as the jobs list's page titles (pages/jobs.vue). The labels are spelled out,
// not built from the status, so the i18n key check can find them.
const MENU_STATUSES = {
  // what ran : ended one way or the other
  past: [
    { status: 'success', icon: 'check', label: () => t('jobs.menu.success') },
    { status: 'warning', icon: 'triangle-exclamation', label: () => t('jobs.menu.warning') },
    { status: 'failed', icon: 'xmark', label: () => t('jobs.menu.failed') },
    { status: 'aborted', icon: 'ban', label: () => t('jobs.menu.aborted') },
    { status: 'rejected', icon: 'thumbs-down', label: () => t('jobs.menu.rejected') },
    { status: 'abandoned', icon: 'plug-circle-xmark', label: () => t('jobs.menu.abandoned') },
  ],
  // what is going on now : running, paused after a step, or waiting for someone's approval
  present: [
    { status: 'running', icon: 'play', label: () => t('jobs.menu.running') },
    { status: 'paused', icon: 'pause', label: () => t('jobs.menu.paused') },
    { status: 'approve', icon: 'hourglass-half', label: () => t('jobs.menu.approve') },
  ],
};

// COMPUTED

// on the jobs list a status filters in place ; elsewhere it opens the jobs list on it
function pick(status) {
  if (props.inPlace) emit('select', status);
  else router.push(jobsPath(status));
}

// the jobs in time : the past ones (ended), the present ones (running, waiting for an approval)
// and the future ones (on a schedule, or stored to be submitted again). Every job is at the
// header's Jobs link (/jobs/all).
// every badge shown at once : the jobs' counts and the future ones all known (each future count
// is read, or null when the user may not open its page), grey pills until then
const futureKnown = computed(() => Object.values(futureCounts.value).every((v) => v !== undefined));
const badgesShown = computed(() => (!can('showJobs') || countsKnown.value) && futureKnown.value);

const sections = computed(() => {
  const sections = [];
  if (can('showJobs')) {
    const count = (status) => jobCounts.value?.[status] || 0;
    const items = (list) =>
      list.map((m) => ({
        title: m.label(),
        icon: m.icon,
        badge: badgesShown.value ? count(m.status) : null,
        badgeLoading: !badgesShown.value,
        // what is going on now (running, paused, waiting for an approval) : its count stands out, in
        // orange, while there is any
        badgeAlert: badgesShown.value && ['running', 'paused', 'approve'].includes(m.status) && count(m.status) > 0,
        active: props.inPlace && props.status === m.status,
        action: () => pick(m.status),
      }));
    // in time's order : the past, the present, then the future below
    sections.push({ title: t('jobs.menu.past'), items: items(MENU_STATUSES.past) });
    sections.push({ title: t('jobs.menu.present'), items: items(MENU_STATUSES.present) });
  }
  // job states as the rest of the menu (the pages keep their own titles, Schedules and Stored jobs)
  const future = [
    {
      title: t('jobs.menu.scheduled'),
      icon: 'clock',
      link: '/jobs/scheduled',
      badge: badgesShown.value ? futureCounts.value.schedules : null,
      badgeLoading: !badgesShown.value,
    },
    {
      title: t('jobs.menu.stored'),
      icon: 'floppy-disk',
      link: '/jobs/stored',
      badge: badgesShown.value ? futureCounts.value.stored : null,
      badgeLoading: !badgesShown.value,
    },
    // the app's own maintenance tasks (the job retention, the nightly backup ...) : an admin's,
    // as their route says (showSettings)
    {
      title: t('jobs.menu.system'),
      icon: 'gears',
      link: '/jobs/system',
      badge: badgesShown.value ? futureCounts.value.system : null,
      badgeLoading: !badgesShown.value,
    },
  ].filter((i) => mayOpen(i.link, store.profile?.options));
  if (future.length) sections.push({ title: t('jobs.menu.future'), items: future });
  return sections;
});

// METHODS

/**
 * Reads the jobs' counts again, for a user who may see them.
 */
function loadCounts() {
  if (can('showJobs')) loadJobCounts();
}

/**
 * Reads the Future badges' counts again (lib/jobsMenuCounts.js), as the user may see them.
 */
function loadFutureCounts() {
  return readFutureCounts(store.profile?.options);
}

// MOUNT

onMounted(loadCounts);
// as soon as the user's profile is known (a sign-in straight onto a jobs page opens the menu before
// it is read : what the user may see is not known yet), and again with each new one
watch(() => store.profile?.options, loadFutureCounts, { immediate: true });
// a schedule or a stored job added or deleted on its page : read again when the page changes
watch(() => route.path, loadFutureCounts);
// and again whenever the jobs change (lib/liveEvents.js) : the counts follow a job starting,
// ending, or waiting for approval
useLiveEvent('jobs', loadCounts);
</script>
<template>
  <BsSidebar :sections="sections" storageKey="af_jobs_sidebar_collapsed" />
</template>
