<script setup>
/******************************************************************/
/*                                                                */
/*  The profile's Approvals view : the user's approval            */
/*  delegations (server/src/models/approvalDelegation.model.js),  */
/*  a user away handing their approvals to another user, to the   */
/*  members of a group or to the holders of a role for a while,   */
/*  in two tabs (the page's, lib/delegations.js delegationTabs),  */
/*  each a table as the other lists have : its search, columns    */
/*  and export on the page's title line, its pager under it.      */
/*    My delegations : those that have not ended, each to remove  */
/*      (one kept in a repository or by the config seed is        */
/*      changed there, said on its row) ; New delegation (the     */
/*      page's button, openNew) asks what to (Delegate to : User, */
/*      Group, Role, the name field following it), from, to, why. */
/*    Delegated to me : who hands me their approvals, by name or  */
/*      through one of my groups or roles, read only.             */
/*  A user whose roles turn allowApprovalDelegation off is told   */
/*  so instead of the New button.                                 */
/*                                                                */
/*  @prop tab: String - the tab open, mine or to-me               */
/*  @prop toolbarTo: String - a selector the table's search and   */
/*      buttons move to (the page's title line)                   */
/*  @prop pagerTo: String - a selector its pager moves to         */
/*  @emits allowed: Boolean - whether the user may delegate,      */
/*      once read (the page shows New delegation then)            */
/*  @emits counts: Object - { mine, toMe }, the rows of each      */
/*      list once read, for the tabs' counts                      */
/*  @expose openNew - opens the New delegation dialog             */
/*                                                                */
/******************************************************************/
import { ref, computed, onMounted, watch } from 'vue';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import Helpers from '@/lib/Helpers';
import {
  delegationColumns,
  keptElsewhere,
  delegateField,
  delegateRefOf,
  delegateSuggestions,
  delegateTypeChoices,
  delegateRoleNames,
  delegateRoleChoices,
} from '@/lib/delegations';
import { useAppStore } from '@/stores/app';
import { tableButtons } from '@/lib/titleButtons';
import { pagerSkeleton } from '@/lib/pageSkeleton';
import { useRoute } from 'vue-router';

const URL = '/api/v2/profile/delegations';
const props = defineProps({
  tab: { type: String, default: 'mine' },
  toolbarTo: { type: String, default: null },
  pagerTo: { type: String, default: null },
});
const emit = defineEmits(['allowed', 'counts']);
const { t } = useI18n();
const store = useAppStore();

// ─── the delegations ──────────────────────────────────────────────────────────
const mine = ref([]);
const toMe = ref([]);
const today = ref('');
const allowed = ref(true);
const loaded = ref(false);

/**
 * Reads the user's delegations and those to them ; an error says why and leaves them empty.
 *
 * Returns:
 *   Promise<void>: when they are read.
 */
async function load() {
  try {
    const result = await axios.get(URL);
    const data = result.data || {};
    mine.value = data.mine || [];
    toMe.value = data.toMe || [];
    today.value = data.today || '';
    allowed.value = data.allowed !== false;
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, t('delegations.failed')));
  } finally {
    loaded.value = true;
    emit('allowed', allowed.value);
    emit('counts', { mine: mine.value.length, toMe: toMe.value.length });
  }
}
onMounted(load);

// the tab open : Delegated to me, else the user's own
const toMeOpen = computed(() => props.tab === 'to-me');
// the columns : to whom (mine), whose and to whom (to me : the user, or one of their groups or
// roles), from, to, why
const mineColumns = computed(() => delegationColumns(t));
const toMeColumns = computed(() => delegationColumns(t, { user: true }));

// ─── New delegation ───────────────────────────────────────────────────────────
const dialog = ref(false);
const form = ref({ delegate_type: 'user', delegate_to: '', start: '', end: '', comment: '' });
const saving = ref(false);
// the type choices, and the name field as the type chosen has it (label, icon, example, help)
const typeChoices = computed(() => delegateTypeChoices(t));
const nameField = computed(() => delegateField(t, form.value.delegate_type, { mine: true }));
// the names offered for the type chosen, where the user may list them ; typing stays free
const suggestions = ref([]);
watch(
  () => [dialog.value, form.value.delegate_type],
  async ([open, type]) => {
    suggestions.value = [];
    if (!open) return;
    const names = await delegateSuggestions(type, store.profile);
    // still the type asked for (another may have been chosen meanwhile)
    if (form.value.delegate_type === type) suggestions.value = names;
  },
);
// a role is picked from every role of the app (names only, readable by anyone), not typed : read
// once the dialog opens ; the name typed for a user or group does not carry over to it
const roleNames = ref([]);
const roleChoices = computed(() => delegateRoleChoices(t, roleNames.value));
const isRole = computed(() => form.value.delegate_type === 'role');
watch(dialog, async (open) => {
  if (open && !roleNames.value.length) roleNames.value = await delegateRoleNames(store.profile);
});
watch(
  () => form.value.delegate_type,
  (type, before) => {
    if (type === 'role' || before === 'role') form.value.delegate_to = '';
  },
);
// what is wrong with what is typed, said under its field
const problem = computed(() => {
  const f = form.value;
  if (!delegateRefOf(f.delegate_type, f.delegate_to)) return 'delegate_to';
  if (!f.start) return 'start';
  if (!f.end || f.end < f.start) return 'end';
  return null;
});

/** Opens the New delegation dialog, from today to today. */
function openNew() {
  form.value = { delegate_type: 'user', delegate_to: '', start: today.value, end: today.value, comment: '' };
  dialog.value = true;
}
defineExpose({ openNew });

/**
 * Keeps the delegation typed ; the server's refusal (an overlap, oneself) is said as it says it.
 *
 * Returns:
 *   Promise<void>: when it is kept, or refused.
 */
async function save() {
  if (problem.value || saving.value) return;
  saving.value = true;
  try {
    const f = form.value;
    await axios.post(URL, {
      delegate_type: f.delegate_type,
      delegate_to: delegateRefOf(f.delegate_type, f.delegate_to),
      start: f.start,
      end: f.end,
      comment: f.comment,
    });
    toast.success(t('delegations.added'));
    dialog.value = false;
    await load();
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, t('delegations.failed')));
  } finally {
    saving.value = false;
  }
}

// ─── Remove ───────────────────────────────────────────────────────────────────
const removing = ref(null);

/**
 * Removes the delegation asked about.
 *
 * Returns:
 *   Promise<void>: when it is removed, or refused.
 */
async function remove() {
  const row = removing.value;
  if (!row) return;
  try {
    await axios.delete(`${URL}/${encodeURIComponent(row.id)}`);
    mine.value = mine.value.filter((x) => x.id !== row.id);
    emit('counts', { mine: mine.value.length, toMe: toMe.value.length });
    toast.success(t('delegations.removed'));
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, t('delegations.failed')));
  } finally {
    removing.value = null;
  }
}
// the pager under the card as it was left (lib/pageShape.js), grey while the lists are read
const keptPager = pagerSkeleton(useRoute().path);
</script>
<template>
  <!-- Remove : asked first -->
  <BsModal v-if="removing" size="md" icon="trash" @close="removing = null">
    <template #title>{{ t('delegations.remove') }}</template>
    <template #default>
      <p class="mb-0 fs-6">{{ t('delegations.removeConfirm', { name: removing.delegate_to }) }}</p>
    </template>
    <template #footer>
      <BsButton icon="trash" colorClass="danger" @click="remove()">{{ t('delegations.remove') }}</BsButton>
    </template>
  </BsModal>
  <!-- New delegation : what to (a user, a group, a role) and which, from, to, why ; each label
       above its field, its icon on the left -->
  <BsModal v-if="dialog" size="md" icon="user-clock" @close="dialog = false">
    <template #title>{{ t('delegations.new') }}</template>
    <template #default>
      <BsInput
        type="select"
        v-model="form.delegate_type"
        :label="t('delegations.delegateTo')"
        icon="user-check"
        :values="typeChoices"
        :isFloating="false"
        :help="t('delegations.delegateTypeHelp')"
      />
      <!-- a role : a dropdown of every role of the app -->
      <BsInput
        v-if="isRole"
        type="select"
        v-model="form.delegate_to"
        :label="nameField.label"
        :icon="nameField.icon"
        :values="roleChoices"
        :isFloating="false"
        :help="nameField.help"
      />
      <!-- a user or a group : typed, with the names the user may list offered -->
      <div v-else class="mb-3">
        <label class="form-label fw-bold" for="af-deleg-to">{{ nameField.label }}</label>
        <div class="input-group">
          <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" :icon="nameField.icon" /></span>
          <input
            id="af-deleg-to"
            v-model="form.delegate_to"
            class="form-control"
            list="af-deleg-to-options"
            autocomplete="off"
            :placeholder="nameField.placeholder"
            :class="{ 'is-invalid': form.delegate_to && problem === 'delegate_to' }"
          />
        </div>
        <!-- the names offered, where the user may list them -->
        <datalist id="af-deleg-to-options">
          <option v-for="n in suggestions" :key="n" :value="n" />
        </datalist>
        <div class="form-text">{{ nameField.help }}</div>
      </div>
      <div class="mb-3">
        <label class="form-label fw-bold" for="af-deleg-start">{{ t('delegations.start') }}</label>
        <div class="input-group">
          <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="calendar" /></span>
          <input id="af-deleg-start" v-model="form.start" type="date" class="form-control" />
        </div>
        <div class="form-text">{{ t('delegations.startHelp') }}</div>
      </div>
      <div class="mb-3">
        <label class="form-label fw-bold" for="af-deleg-end">{{ t('delegations.end') }}</label>
        <div class="input-group">
          <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="calendar" /></span>
          <input
            id="af-deleg-end"
            v-model="form.end"
            type="date"
            class="form-control"
            :class="{ 'is-invalid': problem === 'end' && form.end }"
          />
        </div>
        <div class="form-text">{{ t('delegations.endHelp') }}</div>
      </div>
      <div>
        <label class="form-label fw-bold" for="af-deleg-comment">{{ t('delegations.comment') }}</label>
        <div class="input-group">
          <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="comment" /></span>
          <input id="af-deleg-comment" v-model="form.comment" class="form-control" maxlength="500" />
        </div>
        <div class="form-text">{{ t('delegations.commentHelp') }}</div>
      </div>
    </template>
    <template #footer>
      <BsButton icon="save" :disabled="!!problem || saving" @click="save()">{{ t('settings.common.save') }}</BsButton>
    </template>
  </BsModal>

  <!-- while the lists are read : the open tab's table, and its search and buttons on the title
       line, grey (lib/titleButtons.js), so nothing moves when they come -->
  <template v-if="!loaded">
    <AppSkeleton shape="table" :count="1" />
    <Teleport v-if="toolbarTo" defer :to="toolbarTo">
      <AppSkeleton shape="buttons" :widths="tableButtons('delegations', { selectable: false })" :delay="0" />
    </Teleport>
    <!-- the pager under the card, grey, as the page's placeholder drew it -->
    <Teleport v-if="pagerTo && keptPager" defer :to="pagerTo">
      <AppSkeleton shape="pager" :pager="keptPager" />
    </Teleport>
  </template>
  <!-- Delegated to me : who hands me their approvals, read only -->
  <BsDataTable
    v-else-if="toMeOpen"
    key="to-me"
    framed
    :toolbarTo="toolbarTo"
    :pagerTo="pagerTo"
    :items="toMe"
    :columns="toMeColumns"
    :selectable="false"
    linkColumn="none"
    name="delegations-to-me"
    :exportName="t('delegations.toMe')"
    :empty="t('delegations.noneToMe')"
  />
  <!-- My delegations : each to remove, but one kept elsewhere -->
  <template v-else>
    <!-- the user's roles do not let them delegate : said once, above the list -->
    <div v-if="!allowed" class="text-body-secondary fst-italic mb-3">{{ t('delegations.notAllowed') }}</div>
    <BsDataTable
      key="mine"
      framed
      :toolbarTo="toolbarTo"
      :pagerTo="pagerTo"
      :items="mine"
      :columns="mineColumns"
      :selectable="false"
      linkColumn="none"
      name="delegations-mine"
      :exportName="t('delegations.mine')"
      :empty="t('delegations.noneMine')"
    >
      <template #row-actions="{ item }">
        <!-- one kept in a repository or by the config seed : changed there, said instead of a menu -->
        <span
          v-if="keptElsewhere(item)"
          class="px-2 text-body-secondary"
          :title="
            keptElsewhere(item) === 'seed'
              ? t('delegations.keptBySeed')
              : t('delegations.keptInRepository', { name: item.repository })
          "
          ><FaIcon icon="lock"
        /></span>
        <div v-else class="dropdown">
          <button
            type="button"
            class="bs-dt-row-menu px-2"
            data-bs-toggle="dropdown"
            data-bs-popper-config='{"strategy":"fixed"}'
            @click.stop
            :aria-label="t('common.actions')"
          >
            <FaIcon icon="ellipsis-vertical" />
          </button>
          <ul class="dropdown-menu dropdown-menu-end">
            <li>
              <a class="dropdown-item text-danger" href="#" @click.prevent="removing = item">
                <FaIcon icon="trash" class="me-2" />{{ t('delegations.remove') }}
              </a>
            </li>
          </ul>
        </div>
      </template>
    </BsDataTable>
  </template>
</template>
