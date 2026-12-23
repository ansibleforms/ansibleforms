<script setup>
/******************************************************************/
/*                                                                */
/*  The screen while the app starts                               */
/*                                                                */
/*  The header and the page to come's own frame, so the first     */
/*  frame already looks like that page rather than a bare spinner */
/*  on a white page : while the database is checked, or a single  */
/*  sign-on finishes (lib/ssoReturn.js). The header only with a   */
/*  session (or on the way back from a sign-on) : nobody signed   */
/*  in goes to the login page, which has none.                    */
/*                                                                */
/*  The page to come is read from the address (the router may    */
/*  not have read it yet) :                                       */
/*    - the forms page (the start page, after a sign-in) : its    */
/*      own frame with grey tiles (AppFormsLoading)               */
/*    - a page lib/pageSkeleton.js knows (the jobs, the settings, */
/*      a form, the profile, the designer) : its left menu, its   */
/*      title and its content's placeholders (AppPageSkeleton)    */
/*    - any other : the pages' loading indicator (AppPageLoading) */
/*  so nothing changes on screen but the content filling in.      */
/*                                                                */
/*  A job's page (/jobs/42) with a session : the job is read at   */
/*  once, without its output (lib/jobSummaryCache.js), and its    */
/*  facts drawn as the page draws them (AppJobFacts) ; only its   */
/*  output and its workflow graph stay placeholders. Its title    */
/*  line too : its search and its buttons (AppJobActions), by the */
/*  same rules from the job and the token's user, inert until the */
/*  page takes their place. The page then takes that read, its    */
/*  first frame the same facts and buttons. A read that fails     */
/*  keeps the placeholders.                                       */
/*                                                                */
/******************************************************************/

import { ref, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import TokenStorage from '@/lib/TokenStorage';
import BaseUrl from '@/lib/BaseUrl';
import { ssoReturning } from '@/lib/ssoReturn';
import { useAppStore } from '@/stores/app';
import State from '@/lib/State';
import { pageSkeleton } from '@/lib/pageSkeleton';
import { wasHeld } from '@/lib/designerHeld';
import { slugOf } from '@/lib/formsPath';
import { statusFromSlug } from '@/lib/jobsPath';
import { profileViews, profileMenuViews } from '@/config/profileViews';
import { designerViews } from '@/config/designerViews';
import { remembered } from '@/lib/menuMemory';
import { askJobSummary } from '@/lib/jobSummaryCache';
import { relaunchActions } from '@/lib/relaunchMenu';
import { hasGraph, workflowViewportHeight } from '@/lib/workflowLayout';

// INIT

const i18n = useI18n();
const { t, locale } = i18n;
const store = useAppStore();

const hasSession = TokenStorage.isAuthenticated() || ssoReturning;
// the user of the token, as the app's start puts it on the store a moment later (State.loadProfile)
// : the header and the menus show what the user may open from the first frame
if (TokenStorage.isAuthenticated() && !store.profile) store.profile = TokenStorage.getPayload()?.user || null;
// the header's announcements, the instance's name and label, the logo : asked for now, with the
// database check, rather than after it (State.init asks again) - they come with the page instead
// of pushing it down a moment after it is drawn. Public, so harmless before the session is checked
if (hasSession) {
  State.loadAppConfig();
  State.loadLogo();
}

// ------------------------------------------------------------------
// the page to come, from the address
// ------------------------------------------------------------------
const path = window.location.pathname.slice(BaseUrl.length) || '/';
// the forms page at / and /forms/<category>
const formsMatch = path.match(/^\/(?:forms(?:\/(.*))?)?\/?$/);
const toForms = !!formsMatch;
const category = formsMatch?.[1] && formsMatch[1] !== 'all' ? decodeURIComponent(formsMatch[1]) : '';
// any other page known by its address
const look = hasSession && !toForms ? pageSkeleton(path, i18n, store.profile?.options) : null;

// ------------------------------------------------------------------
// a job's page : the job read now, without its output, its facts drawn from it
// ------------------------------------------------------------------
const job = ref(null);
// only with a token of the user's own (not on the way back from a sign-on : its tokens come
// later) ; the app's token goes with the read (plugins/index.js)
if (look?.job && TokenStorage.isAuthenticated() && !ssoReturning) {
  askJobSummary(look.job)
    .then((data) => {
      if (data && typeof data === 'object') job.value = data;
    })
    .catch(() => {
      // not read (an expired token, a job gone) : its placeholders stay, the page says why
    });
}
// its workflow graph's placeholder, as tall as the graph will be (lib/workflowLayout.js)
const graphShown = computed(() => hasGraph(job.value));
const graphHeight = computed(() => workflowViewportHeight(job.value?.awx_workflow, window.innerHeight));
// its Relaunch as the page draws it from the same read : once its choices are in it (an ended
// job's read carries them, GET /api/v2/job/:id), a split button when there is a second choice
// a build has no relaunch choices (it is built again as it is) : ready at once
const relaunchReady = computed(() => !!job.value && (job.value.job_type === 'build' || 'relaunchOptions' in job.value));
const relaunchMenu = computed(() => relaunchActions(job.value?.relaunchOptions, t));

// ------------------------------------------------------------------
// the left menus of the pages that build their own
// ------------------------------------------------------------------
// the jobs list's status, highlighted in its menu
const jobsStatus = look?.list ? statusFromSlug(path.split('/')[2] || '') : null;
// a form : the category browsed before it, as the form's page highlights it
function browsedCategory() {
  try {
    return sessionStorage.getItem('af_forms_category');
  } catch (e) {
    return null;
  }
}
// the profile's views, the one of the address open
const profileMenu = computed(() => [
  {
    title: '',
    items: profileMenuViews(
      profileViews(t, () => store.profile?.options),
      locale.value,
    ).map((v) => ({ title: v.label(), icon: v.icon, active: v.name === look?.view, action: () => {} })),
  },
]);
// the designer's views, greyed out as until the designer is started
// the designer's sections' counts shown last (composables/useSectionCounts.js)
const designerCounts = remembered('designerCounts', null);
const designerMenu = computed(() => [
  {
    title: '',
    items: [...designerViews(t)]
      .sort((a, b) => a.label().localeCompare(b.label(), locale.value))
      .map((v) => ({
        title: v.label(),
        icon: v.icon,
        // as the designer was the last time its lock was read here (lib/designerHeld.js) : its
        // sections usable, the one the address names open ; greyed out while it was off
        disabled: !wasHeld(),
        active: wasHeld() && slugOf(v.name) === path.split('/')[2],
        // its count as shown last (lib/menuMemory.js, kept across the reload) ; a grey pill without
        badge: wasHeld() ? (designerCounts.value?.[v.name] ?? null) : null,
        badgeLoading: wasHeld() && designerCounts.value == null,
        action: () => {},
      })),
  },
]);
</script>

<template>
  <AppNav v-if="hasSession" />
  <AppFormsLoading v-if="hasSession && toForms" :category="category" />
  <!-- a page known by its address : its frame, its title, its placeholders -->
  <div v-else-if="look" :class="look.fill ? 'af-fill-page' : 'flex-shrink-0'">
    <main class="d-flex flex-nowrap af-settings-layout" :class="{ 'af-with-sidebar': look.fill }">
      <AppSidebar v-if="look.frame === 'settings'" :path="path" />
      <AppJobsSidebar v-else-if="look.frame === 'jobs'" :jobs="[]" :loaded="false" :status="jobsStatus" />
      <AppFormsMenu v-else-if="look.frame === 'form'" class="d-none d-md-block" :currentCategory="browsedCategory()" />
      <BsSidebar
        v-else-if="look.frame === 'profile'"
        :sections="profileMenu"
        storageKey="af_profile_sidebar_collapsed"
      />
      <BsSidebar
        v-else-if="look.frame === 'designer'"
        :sections="designerMenu"
        storageKey="af_designer_sidebar_collapsed"
      />
      <!-- the designer : its page while off, all of it (it is off most of the time), as the designer
           page shows it until it has read the lock -->
      <AppDesignerOffPage v-if="look.frame === 'designer' && !wasHeld()" />
      <AppPageSkeleton v-else :page="look" :delay="0">
        <!-- a job read : its title line as its page draws it (pages/jobs.vue), its search and its
             buttons, inert (no click, no focus) but looking as usual - the page replaces them -->
        <template v-if="job" #headerActions>
          <BsSearch inert :title="t('jobs.findInOutputHint')" />
          <AppJobActions :job="job" :relaunchReady="relaunchReady" :relaunchMenu="relaunchMenu" inert />
        </template>
        <!-- a job read : its facts as its page draws them, placeholders only for its graph and its
             output (pages/jobs.vue, the same order) -->
        <template v-if="job" #default>
          <div class="row af-job-output">
            <div class="col">
              <AppJobFacts :job="job" />
              <AppSkeleton v-if="graphShown" shape="graph" :count="3" :height="graphHeight" :delay="0" />
              <AppSkeleton shape="output" :count="14" :delay="0" />
            </div>
          </div>
        </template>
      </AppPageSkeleton>
    </main>
  </div>
  <AppPageLoading v-else />
</template>
