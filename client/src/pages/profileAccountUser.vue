<script setup>
/******************************************************************/
/*                                                                */
/*  The signed-in user's own record (Profile > Account > its      */
/*  name, /profile/account/user/<name>) : a record page as the    */
/*  Settings ones, a Details tab and Save on its title line.      */
/*                                                                */
/*  What the user may change of itself : its description always,  */
/*  its email for a local account only (an LDAP, Entra ID or      */
/*  OpenID Connect user's email is written again from its         */
/*  directory at every sign-in). Its name, username, login type,  */
/*  latest sign-in, groups and roles are read only.               */
/*                                                                */
/*  Read from GET /api/v2/profile/account, saved with PATCH       */
/*  /api/v2/profile/account (server lib/profileAccount.js) : the  */
/*  user's own row, never another user's.                         */
/*                                                                */
/******************************************************************/
import { ref, computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { useSingleTab } from '@/composables/useSingleTab';
import { useRecordSearch } from '@/composables/useRecordSearch';
import { useProfileMenu } from '@/composables/useProfileMenu';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

// ─── the profile's menu, Account open ─────────────────────────────────────────
const { views, sidebarSections } = useProfileMenu('account');
const accountView = views.find((v) => v.name === 'account');

// ─── the record ───────────────────────────────────────────────────────────────
const authenticated = ref(false);
const loaded = ref(false);
// the name in the address ; the record shown is always the signed-in user's own
const userName = computed(() => String(route.params.name || ''));
const account = ref(null); // as read : { user, groups, roles }
const user = computed(() => account.value?.user || null);
const edit = ref(null); // as edited : { description, email }
const saving = ref(false);

// the fields the user may change, as the server says (lib/profileAccount.js editableOf)
const canEditEmail = computed(() => !!user.value?.editable?.email);
// a record's editable fields, from its row
const editable = (row) => ({ description: row?.own_description ?? '', email: row?.email ?? '' });
const FIELDS = ['description', 'email'];
const dirty = computed(
  () =>
    !!user.value &&
    !!edit.value &&
    FIELDS.some((k) => String(edit.value[k] ?? '').trim() !== String(editable(user.value)[k] ?? '').trim()),
);
// leaving with changes asks first, and may save them on the way
useUnsavedGuard(dirty, () => save());

// an email as the users' pages check it : something@something.tld, or none
const emailValid = computed(() => !edit.value?.email || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(edit.value.email.trim()));

/**
 * Takes the account read (or saved) as the record, and its editable fields as the edit.
 *
 * Args:
 *   data (object): { user, groups, roles }.
 */
function takeAccount(data) {
  account.value = data || { user: null, groups: [], roles: [] };
  edit.value = user.value ? editable(user.value) : null;
  // the address names the user's own : another name (an old link) gives way to it
  const own = user.value?.username;
  if (own && own !== userName.value) {
    router.replace({ name: route.name, params: { ...route.params, name: own }, query: route.query }).catch(() => {});
  }
}

/**
 * Reads the user's own account ; an error says why and leaves the page empty.
 *
 * Returns:
 *   Promise<void>: when read.
 */
async function load() {
  try {
    takeAccount((await axios.get('/api/v2/profile/account')).data);
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err));
    takeAccount(null);
  }
  loaded.value = true;
}

/**
 * Saves the description, and a local account's email (PATCH /api/v2/profile/account).
 *
 * Returns:
 *   Promise<boolean>: whether it was saved (true too when there was nothing to save).
 */
async function save() {
  if (!dirty.value) return true;
  if (canEditEmail.value && !emailValid.value) {
    toast.warning(t('settings.users.emailInvalid'));
    return false;
  }
  saving.value = true;
  try {
    const body = { description: edit.value.description.trim() };
    if (canEditEmail.value) body.email = edit.value.email.trim();
    const result = await axios.patch('/api/v2/profile/account', body);
    takeAccount(result.data);
    toast.success(t('settings.common.nameUpdated', { name: user.value?.username || userName.value }));
    return true;
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err));
    return false;
  } finally {
    saving.value = false;
  }
}

// ─── the read-only facts ──────────────────────────────────────────────────────
const DASH = '–';
// the name its directory gave it ; a local account has none
const displayName = computed(() => user.value?.display_name || DASH);
const loginType = computed(() => Profile.loginType(t, user.value?.source || 'local'));
// its latest sign-in, in the user's zone ; none recorded yet, a dash
const lastSignIn = computed(() => (user.value?.last_login ? Helpers.formatServerDate(user.value.last_login) : DASH));
// its groups (an LDAP or SSO user's as type/name) and roles, by name
const groupNames = computed(
  () =>
    (account.value?.groups || [])
      .map((g) => (g.source && g.source !== 'local' ? `${g.source}/${g.name}` : g.name))
      .join(', ') || DASH,
);
const roleNames = computed(() => (account.value?.roles || []).map((r) => r.name).join(', ') || DASH);
// the email's help : a directory user's comes from its directory
const emailHelp = computed(() =>
  canEditEmail.value ? t('profilePage.accountUser.emailHelp') : t('profilePage.accountUser.emailFromDirectory'),
);

// ─── the search ───────────────────────────────────────────────────────────────
// a word typed in the title line's search narrows the fields to those whose label, help or value
// has it, as on the Settings record pages
const { search, searching, matchingKeys } = useRecordSearch();
const shownFields = computed(() =>
  matchingKeys([
    ['name', t('settings.fields.name'), displayName.value],
    ['description', t('settings.fields.description'), t('profilePage.accountUser.descriptionHelp')],
    ['email', t('settings.fields.email'), emailHelp.value],
    ['username', t('profilePage.username'), user.value?.username || ''],
    ['loginType', t('profilePage.loginType'), loginType.value.label],
    ['lastLogin', t('settings.directory.lastLogin'), lastSignIn.value],
    ['groups', t('profilePage.groups'), groupNames.value],
    ['roles', t('profilePage.roles'), roleNames.value],
  ]),
);
const fieldShown = (key) => shownFields.value.includes(key);

// ─── the title ────────────────────────────────────────────────────────────────
// Profile › Account › its name › Details
const pageCrumbs = computed(() => [
  { title: accountView.label(), icon: accountView.icon, to: '/profile/account' },
  {
    title: user.value?.username || (loaded.value ? userName.value : null),
    icon: 'user',
    to: `/profile/account/user/${encodeURIComponent(userName.value)}`,
  },
]);
const { tabs, activeTab, crumbs } = useSingleTab({
  key: 'details',
  label: () => t('settings.common.tabDetails'),
  icon: 'sliders',
  pageCrumbs: () => pageCrumbs.value,
});

onMounted(async () => {
  authenticated.value = !!(await Profile.load());
  if (!authenticated.value) return;
  await load();
});
</script>

<template>
  <AppNav />
  <div class="flex-shrink-0">
    <main class="d-flex flex-nowrap af-settings-layout">
      <BsSidebar :sections="sidebarSections" storageKey="af_profile_sidebar_collapsed" />
      <AppSettings
        v-if="authenticated && loaded"
        icon="user"
        :title="user?.username || userName"
        :crumbs="crumbs"
        :description="t('profilePage.accountUser.description')"
      >
        <!-- narrows the page ; the search box of the other pages -->
        <template v-if="user" #headerActions>
          <BsSearch v-model="search" />
        </template>
        <template v-if="user && !searching" #tabs>
          <ul class="nav nav-tabs mb-0">
            <li v-for="tab in tabs" :key="tab.key" class="nav-item">
              <a
                class="nav-link"
                :class="{ active: activeTab === tab.key }"
                href="#"
                @click.prevent="activeTab = tab.key"
              >
                <FaIcon :icon="tab.icon" class="me-1" />
                {{ tab.label }}
              </a>
            </li>
          </ul>
        </template>
        <template #default>
          <div v-if="!user" class="empty-state">
            <FaIcon icon="user" class="empty-state-icon" />
            <span>{{ t('profilePage.accountUser.notRead') }}</span>
          </div>
          <div v-else class="af-account-details">
            <div v-if="searching && !shownFields.length" class="text-body-secondary fst-italic">
              {{ t('settings.settingsPage.searchNone') }}
            </div>
            <!-- searching : the matches under the tab's name, as Settings > General -->
            <h6
              v-if="searching && shownFields.length"
              class="fw-bold text-body-secondary af-search-tab af-search-first"
            >
              <FaIcon :icon="tabs[0].icon" class="me-1" />{{ tabs[0].label }}
            </h6>
            <!-- Name first (the name its directory gave it ; a local account has none), then
                 Description, then the rest -->
            <BsInput
              v-show="fieldShown('name')"
              class="af-account-field"
              :modelValue="displayName"
              icon="heading"
              :isFloating="false"
              :disabled="true"
              :label="t('settings.fields.name')"
            />
            <BsInput
              v-show="fieldShown('description')"
              class="af-account-field"
              v-model="edit.description"
              icon="info-circle"
              :isFloating="false"
              :help="t('profilePage.accountUser.descriptionHelp')"
              :label="t('settings.fields.description')"
            />
            <BsInput
              v-show="fieldShown('email')"
              class="af-account-field"
              v-model="edit.email"
              type="email"
              icon="envelope"
              :isFloating="false"
              :disabled="!canEditEmail"
              :hasError="canEditEmail && !emailValid"
              :help="emailHelp"
              :label="t('settings.fields.email')"
            />
            <BsInput
              v-show="fieldShown('username')"
              class="af-account-field"
              :modelValue="user.username"
              icon="user"
              :isFloating="false"
              :disabled="true"
              :label="t('profilePage.username')"
            />
            <BsInput
              v-show="fieldShown('loginType')"
              class="af-account-field"
              :modelValue="loginType.label"
              :icon="loginType.icon"
              :isFloating="false"
              :disabled="true"
              :label="t('profilePage.loginType')"
            />
            <BsInput
              v-show="fieldShown('lastLogin')"
              class="af-account-field"
              :modelValue="lastSignIn"
              icon="clock"
              :isFloating="false"
              :disabled="true"
              :label="t('settings.directory.lastLogin')"
            />
            <BsInput
              v-show="fieldShown('groups')"
              class="af-account-field"
              :modelValue="groupNames"
              icon="users"
              :isFloating="false"
              :disabled="true"
              :label="t('profilePage.groups')"
            />
            <BsInput
              v-show="fieldShown('roles')"
              class="af-account-field"
              :modelValue="roleNames"
              icon="user-shield"
              :isFloating="false"
              :disabled="true"
              :label="t('profilePage.roles')"
            />
          </div>
        </template>
        <template v-if="user" #actions>
          <BsButton icon="save" :disabled="!dirty || saving" @click="save()">{{ t('settings.common.save') }}</BsButton>
        </template>
      </AppSettings>
      <!-- the account not read yet : the page as the start-up screen draws it from its address
           (lib/pageSkeleton.js), so nothing moves meanwhile -->
      <AppPageSkeleton v-else :tabs="tabs" :activeTab="activeTab" />
    </main>
  </div>
</template>

<style scoped>
/* the record pages' wide fields */
.af-account-field :deep(.input-group) {
  max-width: 40rem;
}
/* the details end a little above the card's edge : the card zeroes its last field's margin */
.af-account-details {
  padding-bottom: 0.5rem;
}
</style>
