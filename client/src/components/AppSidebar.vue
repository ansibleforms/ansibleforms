<script setup>
/******************************************************************/
/*                                                                */
/*  The left menu of the settings and of the observability pages :   */
/*  the one its page is in (lib/settingsMenu.js)                  */
/*                                                                */
/*  Every entry carries the role option its PAGE requires, and    */
/*  the menu is filtered on it. Keep that field in step with the  */
/*  route's `beforeEnter` guard in router/index.js - if the two   */
/*  disagree the menu offers a link that bounces the user back    */
/*  home, which has happened twice in this codebase.              */
/*                                                                */
/*  It matters because the guards are NOT uniform : showSettings  */
/*  covers most pages, while backups and the server log each      */
/*  have their own option. Filtering per item means an unusable   */
/*  link cannot be rendered, rather than relying on someone       */
/*  remembering to wrap a section by hand.                        */
/*                                                                */
/*  The scheduled and stored jobs are in the jobs menu            */
/*  (AppJobsSidebar), which follows the same rule.                */
/*                                                                */
/*  @props:                                                       */
/*      path: String - the page's address, when the router has    */
/*        not read it yet (the start-up screen)                   */
/*                                                                */
/******************************************************************/

import { useI18n } from 'vue-i18n';
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useAppStore } from '@/stores/app';
import { mayOpen } from '@/lib/routePermission';
import { menuOf, isObservability } from '@/lib/settingsMenu';

const props = defineProps({
  path: { type: String, default: '' },
});

const { t } = useI18n();
const route = useRoute();
// the page's own menu : settled as the page opens, so none changes while the next page comes
const path = props.path || route.path;
const observability = isObservability(path);
const store = useAppStore();

// an item shows when the user may open its link : the role option of its route
// (lib/routePermission.js), never restated here

const sections = computed(() =>
  menuOf(path, t)
    .map((s) => ({ ...s, items: s.items.filter((i) => mayOpen(i.link, store.profile?.options)) }))
    .filter((s) => s.items.length > 0),
);
</script>
<template>
  <!-- each keeps its own folded sections ; the observability's few pages all show at first -->
  <BsSidebar v-if="observability" :sections="sections" storageKey="af_observability_sidebar_collapsed" startOpen />
  <BsSidebar v-else :sections="sections" />
</template>
<style scoped></style>
