<script setup>
/******************************************************************/
/*                                                                */
/*  The designer's Constants section : the constants' files       */
/*  (AppKeySection), their Preview (each constant, its reference  */
/*  and the forms using it), their Visual tab (a table), and the  */
/*  dialogs that add a constant or edit them all.                 */
/*                                                                */
/******************************************************************/
import { ref, computed, inject } from 'vue';
import YAML from 'yaml';
import { toast } from 'vue-sonner';
import {
  constantValueError,
  constantValueRows,
  constantsToArray,
  arrayToConstants,
  flattenConstants,
} from '@/config/constants';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
// what the designer gives its sections (pages/designer.vue, useDesignerConfig)
const {
  busyOrTemplated,
  canDesignForms,
  configTemplated,
  constants,
  constantsVisual,
  dialogsTo,
  editorView,
  formsForPreview,
  lock,
  parseConstantsYaml,
  parsedOrNull,
} = inject('designer');

// the section's own part of the designer (AppKeySection), its toolbar's New and Import
const keySection = ref(null);
// the Visual tab's table, for the toolbar's + button
const visualEditor = ref(null);
// the Add constant dialog (AppAddConstantDialog)
const showAddConstant = ref(false);

/** Opens the Add constant dialog. */
function openAddConstant() {
  showAddConstant.value = true;
}

const canAddConstants = computed(() => parseConstantsYaml() !== null);
const hasEditableConstants = computed(() => {
  const v = parsedOrNull(constants.value);
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;
});

// Edit constants
const showEditConstants = ref(false);
const editConsts = ref([]);

// stable identity per row : the flat list is re-derived on every change, so an
// index key would make vue reuse an input for another row when one is inserted
// or removed
let editConstUid = 0;
function stampConstUids(rows) {
  for (const row of rows) {
    row._uid = ++editConstUid;
    if (row.children) stampConstUids(row.children);
  }
  return rows;
}

function openEditConstants() {
  editConsts.value = stampConstUids(constantsToArray(parseConstantsYaml() || {}));
  showEditConstants.value = true;
}

const flatEditConsts = computed(() => flattenConstants(editConsts.value));

function editConstAddSub(row) {
  if (!row.children) row.children = [];
  // a constant holds either a value or subkeys : the tree is serialized
  // children-first, so a value left on a row that just gained subkeys would be
  // dropped on apply. Clear it so the table shows what will actually persist.
  row.value = '';
  row.children.push({ _uid: ++editConstUid, key: '', value: '', children: [] });
}

function editConstRemove(target, list) {
  if (!list) list = editConsts.value;
  const idx = list.indexOf(target);
  if (idx !== -1) {
    list.splice(idx, 1);
    return true;
  }
  for (const item of list) {
    if (item.children && editConstRemove(target, item.children)) return true;
  }
  return false;
}

function validateConstKeys(arr) {
  const keys = arr.map((c) => c.key.trim());
  if (keys.some((k) => !k)) return false;
  if (new Set(keys).size !== keys.length) return 'duplicate';
  for (const row of arr) {
    if (row.children && row.children.length > 0) {
      const sub = validateConstKeys(row.children);
      if (sub !== true) return sub;
    }
  }
  return true;
}

function trimConstKeys(arr) {
  return arr.map((r) => ({
    ...r,
    key: r.key.trim(),
    children: r.children ? trimConstKeys(r.children) : [],
  }));
}

// The first row whose value is meant to be a list or a map but cannot be parsed.
// Stored as-is it would be its own yaml SOURCE, which reads back as a string.
function findInvalidConstValue(arr) {
  for (const row of arr) {
    if (!(row.children && row.children.length > 0)) {
      const error = constantValueError(row.value);
      if (error) return { key: (row.key || '').trim(), error };
    }
    if (row.children && row.children.length > 0) {
      const invalid = findInvalidConstValue(row.children);
      if (invalid) return invalid;
    }
  }
  return null;
}

function applyEditConstants() {
  const valid = validateConstKeys(editConsts.value);
  if (valid === false) {
    toast.warning(t('designer.constantKeyRequired'));
    return;
  }
  if (valid === 'duplicate') {
    toast.warning(t('designer.constantExists'));
    return;
  }
  const invalid = findInvalidConstValue(editConsts.value);
  if (invalid) {
    toast.warning(t('designer.constantValueInvalid', invalid));
    return;
  }
  constants.value = YAML.stringify(arrayToConstants(trimConstKeys(editConsts.value)));
  showEditConstants.value = false;
}

// ─── the toolbar ──────────────────────────────────────────────────────────────
// a new file and an import (AppKeySection's), and on the YAML tab a constant added, or all of them
// edited, in a dialog
const actions = computed(() => {
  const yaml = editorView.value === 'yaml';
  return [
    ...(keySection.value?.actions || []),
    {
      key: 'add',
      run: openAddConstant,
      show: yaml,
      disabled: busyOrTemplated.value || !canAddConstants.value,
      title: t('designer.addConstant'),
    },
    {
      key: 'edit',
      run: openEditConstants,
      show: yaml,
      disabled: busyOrTemplated.value || !hasEditableConstants.value,
      title: t('designer.editConstants'),
    },
  ];
});

// Format, Diff, Download and Revert : the files' own (AppKeySection), for the designer's toolbar
const tools = computed(() => keySection.value?.tools);

defineExpose({ actions, visualEditor, tools });
</script>
<template>
  <AppKeySection ref="keySection" sectionKey="constants">
    <template #preview>
      <!-- Preview : each constant, its reference ($(NAME)) and the forms using it -->
      <div class="designer-visual">
        <AppValuesPreview :text="constants" mode="constants" :forms="formsForPreview" />
      </div>
    </template>
    <template #visual>
      <!-- Visual : the constants as a table, on the same YAML (saved with Save) -->
      <div class="designer-visual">
        <AppConstantsEditor
          ref="visualEditor"
          v-model="constantsVisual"
          :readOnly="!(lock && lock.match) || configTemplated || !canDesignForms"
        />
      </div>
    </template>
  </AppKeySection>
  <!-- the section's dialogs, where the designer's own are (pages/designer.vue) -->
  <Teleport defer :to="dialogsTo">
    <!-- Modal - add constant -->
    <AppAddConstantDialog v-if="showAddConstant" @close="showAddConstant = false" />

    <!-- Modal - edit constants -->
    <BsModal v-if="showEditConstants" @close="showEditConstants = false" icon="sliders">
      <template #title> {{ t('designer.editConstants') }} </template>
      <template #default>
        <div v-if="editConsts.length === 0" class="text-muted text-center py-3">
          {{ t('settings.settingsPage.noConstants') }}
        </div>
        <div
          v-for="(entry, idx) in flatEditConsts"
          :key="'editconst-' + entry.row._uid"
          class="d-flex align-items-end gap-2 mb-2"
          :style="{ paddingLeft: entry.depth * 1 + 'rem' }"
        >
          <FaIcon
            v-if="entry.depth > 0"
            icon="level-up-alt"
            class="text-muted fa-rotate-90 flex-shrink-0"
            style="font-size: 0.75rem; margin-bottom: 0.75rem"
          />
          <div class="flex-shrink-0" style="width: 14rem">
            <label v-if="idx === 0 || flatEditConsts[idx - 1].depth !== entry.depth" class="form-label fw-bold">{{
              t('settings.settingsPage.key')
            }}</label>
            <div class="input-group">
              <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="tag" /></span>
              <input type="text" class="form-control" v-model="entry.row.key" />
            </div>
          </div>
          <div class="flex-grow-1">
            <template v-if="entry.row.children && entry.row.children.length > 0">
              <label v-if="idx === 0 || flatEditConsts[idx - 1].depth !== entry.depth" class="form-label fw-bold">{{
                t('settings.settingsPage.value')
              }}</label>
              <div class="form-control bg-body-tertiary text-muted fst-italic" style="cursor: default">
                {{ t('settings.settingsPage.subkeyCount', entry.row.children.length) }}
              </div>
            </template>
            <template v-else>
              <label v-if="idx === 0 || flatEditConsts[idx - 1].depth !== entry.depth" class="form-label fw-bold">{{
                t('settings.settingsPage.value')
              }}</label>
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="pen" /></span>
                <textarea
                  class="form-control"
                  :rows="constantValueRows(entry.row.value)"
                  v-model="entry.row.value"
                  :placeholder="t('settings.settingsPage.constantValuePlaceholder')"
                ></textarea>
              </div>
            </template>
          </div>
          <div class="d-flex gap-2 flex-shrink-0" style="margin-bottom: 1px">
            <span
              role="button"
              class="d-flex align-items-center justify-content-center rounded border border-secondary"
              style="width: 2.25rem; height: calc(2.25rem + 2px)"
              @click="editConstAddSub(entry.row)"
              :title="t('settings.settingsPage.addSubkey')"
            >
              <font-awesome-icon icon="plus" style="color: var(--bs-secondary)" />
            </span>
            <span
              role="button"
              class="d-flex align-items-center justify-content-center rounded border border-danger"
              style="width: 2.25rem; height: calc(2.25rem + 2px)"
              @click="editConstRemove(entry.row)"
              :title="t('common.delete')"
            >
              <font-awesome-icon icon="trash" style="color: var(--bs-danger)" />
            </span>
          </div>
        </div>
      </template>
      <template #footer>
        <BsButton icon="check" @click="applyEditConstants()">{{ t('common.apply') }}</BsButton>
      </template>
    </BsModal>
  </Teleport>
</template>
