<script setup>
/******************************************************************/
/*                                                                */
/*  Settings > Appearance > Branding : the app's name, the logo   */
/*  in the top bar and the website icon, one tab each. A tab is   */
/*  its own component, with its own buttons ; all three stay      */
/*  mounted, so a name typed and not saved survives a look at     */
/*  another tab, and leaving the page still asks about it.        */
/*                                                                */
/******************************************************************/
import { ref, computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import Profile from '@/lib/Profile';
import { useRouteTab } from '@/composables/useRouteTab';

const { t } = useI18n();
const authenticated = ref(false);

const tabs = computed(() => [
  { key: 'name', label: t('sidebar.name'), icon: 'font' },
  { key: 'logo', label: t('sidebar.logo'), icon: 'image' },
  { key: 'icon', label: t('sidebar.icon'), icon: 'bookmark' },
]);
const { activeTab, tabLink } = useRouteTab('name', (key) => ['name', 'logo', 'icon'].includes(key));
// the title says the tab : Branding › Logo, each step a link
const crumbs = computed(() => {
  const tab = tabs.value.find((x) => x.key === activeTab.value) || tabs.value[0];
  return [
    { title: t('sidebar.branding'), icon: 'copyright', to: tabLink('name') },
    { title: tab.label, icon: tab.icon, to: tabLink(tab.key) },
  ];
});

onMounted(async () => {
  authenticated.value = !!(await Profile.load());
});
</script>
<template>
  <AppSettingsPage>
    <template v-if="authenticated">
      <AppBrandingName v-show="activeTab === 'name'" v-model:tab="activeTab" :tabs="tabs" :crumbs="crumbs" />
      <AppBrandingLogo v-show="activeTab === 'logo'" v-model:tab="activeTab" :tabs="tabs" :crumbs="crumbs" />
      <AppBrandingIcon v-show="activeTab === 'icon'" v-model:tab="activeTab" :tabs="tabs" :crumbs="crumbs" />
    </template>
  </AppSettingsPage>
</template>
<route lang="yaml">
meta:
  layout: settings
</route>
