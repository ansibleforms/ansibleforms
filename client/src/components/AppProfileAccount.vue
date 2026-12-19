<script setup>
/******************************************************************/
/*                                                                */
/*  The profile's Account view : the signed-in user's own rows,   */
/*  a table a tab, as the lists of Settings > Access show them -  */
/*  the same columns, cells and style, read only (no ticks, no    */
/*  row menu, no New) :                                           */
/*    user    its row of the Users list                           */
/*    groups  its groups, as rows of the Groups list              */
/*    roles   its roles, as rows of the Roles list                */
/*  The rows come from GET /api/v2/profile/account, the user's    */
/*  own whatever it may read (server lib/profileAccount.js) ; the */
/*  columns from the lists' own definitions (config/settings.js,  */
/*  config/roles.js, lib/dataTable.js fieldColumns).              */
/*                                                                */
/*  The User tab's row opens the user's own record page, where   */
/*  it changes its description and email (profileAccountUser).   */
/*                                                                */
/*  @prop tab: String - the open tab (user, groups, roles)        */
/*  @prop toolbarTo: String - where its search, columns and       */
/*      export go (the page's title line)                         */
/*  @prop pagerTo: String - where its pager goes (under the card) */
/*                                                                */
/******************************************************************/
import { ref, computed, onMounted } from 'vue';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import getSettings from '@/config/settings';
import { roleListColumns, requiredRoleDescription } from '@/config/roles';
import { fieldColumns } from '@/lib/dataTable';
import { listColumns } from '@/lib/listSkeleton';
import { tableButtons } from '@/lib/titleButtons';
import { pagerSkeleton } from '@/lib/pageSkeleton';
import { useRoute, useRouter } from 'vue-router';
import Helpers from '@/lib/Helpers';
import BsDataTable from '@/components/BsDataTable.vue';

const props = defineProps({
  tab: { type: String, default: 'user' },
  toolbarTo: { type: String, default: null },
  pagerTo: { type: String, default: null },
});
const { t } = useI18n();

// ─── the rows ─────────────────────────────────────────────────────────────────
const account = ref(null);

/**
 * Reads the user's row, groups and roles ; an error says why and leaves the tables empty.
 *
 * Returns:
 *   Promise<void>: when they are read.
 */
async function load() {
  try {
    const result = await axios.get('/api/v2/profile/account');
    account.value = result.data || {};
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err));
    account.value = { user: null, groups: [], roles: [] };
  }
}
onMounted(load);

// the roles as the Roles list has them : admin and default with their fixed description and
// their Required badge
const REQUIRED_ROLES = ['admin', 'default', 'public'];
const roleRows = (roles) =>
  (roles || []).map((r) => ({
    id: r.name,
    name: r.name,
    description: requiredRoleDescription(t, r.name) || r.description || '',
    required: REQUIRED_ROLES.includes(r.name),
    users: r.users,
    groups: r.groups,
  }));

// ─── the tables ───────────────────────────────────────────────────────────────
// each tab's table : its columns (the list's own), its rows and its name (the export's)
const tables = computed(() => {
  const settings = getSettings(t);
  const data = account.value || { user: null, groups: [], roles: [] };
  return {
    user: {
      columns: fieldColumns(settings.users.fields),
      rows: data.user ? [data.user] : [],
      name: t('settings.users.labelPlural'),
    },
    groups: {
      columns: fieldColumns(settings.groups.fields),
      rows: (data.groups || []).map((g) => ({ ...g, id: g.id ?? `${g.source}/${g.name}` })),
      name: t('settings.settingsPage.groups'),
    },
    roles: {
      columns: roleListColumns(t),
      rows: roleRows(data.roles),
      name: t('settings.settingsPage.roles'),
    },
  };
});
// the pager under the card as it was left (lib/pageShape.js), grey while the account is read, so
// it does not leave and come back between the page's placeholder and the table
const route = useRoute();
const keptPager = pagerSkeleton(route.path);
const open = computed(() => tables.value[props.tab] || tables.value.user);

// the User tab's row opens the user's own record page (pages/profileAccountUser.vue), where its
// description, and a local account's email, are changed ; the groups and roles are read only
const router = useRouter();
const isUserTab = computed(() => !tables.value[props.tab] || props.tab === 'user');

/**
 * Opens the user's own record page from its row.
 *
 * Args:
 *   row (object): the row clicked (the User tab's only row).
 */
function openRow(row) {
  if (!isUserTab.value || !row?.username) return;
  router.push(`/profile/account/user/${encodeURIComponent(row.username)}`);
}
</script>

<template>
  <!-- read : a grey table as the lists' while they load, and its search and buttons on the title
       line, grey (lib/titleButtons.js), so the title line does not empty between the page's
       placeholder and the table -->
  <template v-if="!account">
    <AppSkeleton shape="table" :count="1" :tableColumns="listColumns(`account/${tab}`)" />
    <Teleport v-if="toolbarTo" defer :to="toolbarTo">
      <AppSkeleton shape="buttons" :widths="tableButtons('account', { selectable: false })" :delay="0" />
    </Teleport>
    <Teleport v-if="pagerTo && keptPager" defer :to="pagerTo">
      <AppSkeleton shape="pager" :pager="keptPager" />
    </Teleport>
  </template>
  <!-- the app's data table, as the lists : its header, sorting, its search, columns and export on
       the title line, its pager under the card ; read only -->
  <BsDataTable
    v-else
    :key="tab"
    framed
    :toolbarTo="toolbarTo"
    :pagerTo="pagerTo"
    :items="open.rows"
    :columns="open.columns"
    idKey="id"
    :selectable="false"
    :rowClickSelects="false"
    :name="`account_${tab}`"
    :exportName="Helpers.cleanupString(open.name)"
    :linkColumn="isUserTab ? null : 'none'"
    @row-click="openRow"
  />
</template>
