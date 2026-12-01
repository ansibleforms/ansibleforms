<script setup>
/******************************************************************/
/*                                                                */
/*  The designer's Categories section : the categories' files     */
/*  (AppKeySection), their Preview (the Forms page's menu, from   */
/*  them as they are now), their Visual tab (a table), and the    */
/*  dialogs that add a category or edit them all.                 */
/*                                                                */
/******************************************************************/
import { ref, computed, inject } from 'vue';
import YAML from 'yaml';
import {
  toBlock,
  putKey,
  dropKey,
  yamlText,
  setDocValueIfChanged,
  hoistSeqComment,
  parseDocOrNull,
} from '@/lib/yamlBlock';
import { toast } from 'vue-sonner';
import { availableIcons } from '@/config/icons';
import {
  isDefaultCategory,
  flattenCategories,
  canMoveUp,
  canMoveDown,
  canIndent,
  canOutdent,
  moveCategoryUp,
  moveCategoryDown,
  indentCategory,
  outdentCategory,
  movedCategoryPaths,
} from '@/config/categories';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
// what the designer gives its sections (pages/designer.vue, useDesignerConfig)
const {
  busyOrTemplated,
  canDesignForms,
  categories,
  categoriesVisual,
  configTemplated,
  dialogsTo,
  editorView,
  lock,
  menuPreview,
  parsedOrNull,
  previewCategory,
} = inject('designer');

// the section's own part of the designer (AppKeySection), its toolbar's New and Import
const keySection = ref(null);
// the Visual tab's table, for the toolbar's + button
const visualEditor = ref(null);

// Add category
const showAddCategory = ref(false);
const newCatName = ref('');
const newCatIcon = ref('bars');
const newCatParent = ref('');
const catIconSearch = ref('');

const filteredCatIcons = computed(() => {
  if (!catIconSearch.value) return availableIcons;
  const q = catIconSearch.value.toLowerCase();
  return availableIcons.filter((i) => i.includes(q));
});

function flattenCatNames(cats, prefix) {
  const result = [];
  for (const c of cats) {
    if (!c || !c.name) continue;
    const path = prefix ? prefix + '/' + c.name : c.name;
    result.push({ label: path, value: path });
    if (c.items && c.items.length > 0) {
      result.push(...flattenCatNames(c.items, path));
    }
  }
  return result;
}

const parentCatOptions = computed(() => {
  const cats = parseSeqYaml(categories.value);
  if (!cats) return [];
  return [{ label: t('designer.topLevel'), value: '' }, ...flattenCatNames(cats, '')];
});

function openAddCategory() {
  newCatName.value = '';
  newCatIcon.value = 'bars';
  newCatParent.value = '';
  catIconSearch.value = '';
  showAddCategory.value = true;
}

function findCatByPath(cats, path) {
  const parts = path.split('/');
  let current = cats;
  let target = null;
  for (const part of parts) {
    target = current.find((c) => c && c.name === part);
    if (!target) return null;
    current = target.items || [];
  }
  return target;
}

function doAddCategory() {
  const name = newCatName.value.trim();
  if (!name) {
    toast.warning(t('designer.categoryNameRequired'));
    return;
  }
  const icon = newCatIcon.value || 'bars';
  const cats = parseSeqYaml(categories.value);
  if (cats === null) {
    toast.error(t('designer.badYamlUpdate'));
    return;
  }

  if (newCatParent.value) {
    const parent = findCatByPath(cats, newCatParent.value);
    if (!parent) {
      toast.error(t('designer.badYamlUpdate'));
      return;
    }
    const siblings = parent.items || [];
    if (siblings.some((c) => c && c.name === name)) {
      toast.warning(t('designer.categoryExists'));
      return;
    }
    if (!parent.items) parent.items = [];
    parent.items.push({ name, icon });
    categories.value = YAML.stringify(cats);
  } else {
    if (cats.some((c) => c && c.name === name)) {
      toast.warning(t('designer.categoryExists'));
      return;
    }
    categories.value = appendToSeqYaml(categories.value, { name, icon });
  }
  showAddCategory.value = false;
}

// Edit categories
const showEditCategories = ref(false);
const editCats = ref([]);
const editCatIconIdx = ref(null);
const editCatIconSearch = ref('');

const filteredEditCatIcons = computed(() => {
  if (!editCatIconSearch.value) return availableIcons;
  const q = editCatIconSearch.value.toLowerCase();
  return availableIcons.filter((i) => i.includes(q));
});

// `_path` is the index path of the yaml node the row was cloned from, so the
// apply can write back into that very node (and keep its comments) even after
// the name was changed or the row was dragged to another position.
function cloneCats(cats, path = []) {
  return cats.map((c, i) => {
    const clone = { name: c.name || '', icon: c.icon || 'bars', _path: [...path, i] };
    if (c.items && c.items.length > 0) clone.items = cloneCats(c.items, [...path, i, 'items']);
    return clone;
  });
}

const flatEditCats = computed(() => flattenCategories(editCats.value));

// Reorganizing the tree : nesting could be built but never changed, so moving a
// category under another one meant deleting it and typing the subtree back.
// The icon picker is keyed on a FLAT index, which every one of these shifts -
// it would end up writing into a different category (same reason as
// editCatRemove).
function editCatMove(op, cat) {
  if (editCatIconIdx.value !== null) editCatIconIdx.value = null;
  op(editCats.value, cat);
}

// Paths that the edit has moved or renamed away. A form points at a category by
// path, so those forms stop appearing under it - said out loud rather than
// refused, because reorganizing on purpose is the normal case.
const editCatMovedPaths = computed(() => {
  let before;
  try {
    before = YAML.parse(categories.value) || [];
  } catch {
    before = [];
  }
  if (!Array.isArray(before)) before = [];
  return movedCategoryPaths(before, editCats.value);
});

// base_schema.json pins one entry : `categories` must CONTAIN exactly
// {name: Default, icon: bars}. Renaming that row, restyling it, deleting it or
// giving it subcategories makes EVERY save fail on a raw schema error, so the
// row is locked here the same way the settings categories page locks it
// (config/categories.js, isDefaultCategory - which the move rules also apply).
function isDefaultEditCat(cat, depth) {
  return isDefaultCategory(cat, depth);
}

function openEditCategories() {
  // an alias can't be written back (see catsHaveAlias) : refuse before the
  // modal shows the resolved content as if it were editable
  const doc = parseDocOrNull(categories.value);
  if (doc && catsHaveAlias(doc.contents)) {
    toast.warning(t('designer.aliasNotSupported'));
    return;
  }
  let cats = [];
  if (categories.value) {
    try {
      cats = YAML.parse(categories.value) || [];
    } catch {
      cats = [];
    }
  }
  if (!Array.isArray(cats)) cats = [];
  editCats.value = cloneCats(cats);
  editCatIconIdx.value = null;
  editCatIconSearch.value = '';
  showEditCategories.value = true;
}

function editCatPickIcon(flatIdx) {
  const row = flatEditCats.value[flatIdx];
  // the icon of the Default category is part of what the schema pins
  if (row && isDefaultEditCat(row.cat, row.depth)) return;
  editCatIconIdx.value = editCatIconIdx.value === flatIdx ? null : flatIdx;
  editCatIconSearch.value = '';
}

function editCatSelectIcon(flatIdx, icon) {
  flatEditCats.value[flatIdx].cat.icon = icon;
  editCatIconIdx.value = null;
}

function editCatAddSub(cat) {
  // the flat indices shift as soon as a row is inserted, so an open icon picker
  // would end up writing into another category (same reason as editCatRemove)
  if (editCatIconIdx.value !== null) editCatIconIdx.value = null;
  if (!cat.items) cat.items = [];
  cat.items.push({ name: '', icon: 'bars' });
}

function editCatRemove(cat) {
  if (editCatIconIdx.value !== null) editCatIconIdx.value = null;
  function removeFrom(list) {
    const idx = list.indexOf(cat);
    if (idx >= 0) {
      list.splice(idx, 1);
      return true;
    }
    for (const item of list) {
      if (item.items && removeFrom(item.items)) return true;
    }
    return false;
  }
  removeFrom(editCats.value);
}

// An Alias ('- *catA', 'items: *subs') is neither a Map nor a Seq, so the
// rebuild below cannot address it : it would create a brand new node from the
// few properties the modal shows, dropping everything else the anchor carries
// and expanding the alias. Refuse the edit instead.
function catsHaveAlias(node) {
  if (YAML.isAlias(node)) return true;
  if (!YAML.isSeq(node)) return false;
  for (const item of node.items) {
    if (YAML.isAlias(item)) return true;
    if (YAML.isMap(item) && catsHaveAlias(item.get('items'))) return true;
  }
  return false;
}

// Rebuild the category sequence on top of the nodes it was cloned from, so the
// comments of the entries that were not touched survive the edit.
function buildCleanCatNodes(doc, cats) {
  const nodes = [];
  for (const c of cats) {
    const name = (c.name || '').trim();
    if (!name) continue;
    let node = Array.isArray(c._path) ? doc.getIn(c._path) : null;
    if (YAML.isMap(node)) {
      setDocValueIfChanged(node, 'name', name);
      setDocValueIfChanged(node, 'icon', c.icon);
    } else {
      node = doc.createNode({ name, icon: c.icon });
    }
    const children = c.items && c.items.length > 0 ? buildCleanCatNodes(doc, c.items) : [];
    if (children.length > 0) {
      const sub = node.get('items');
      if (YAML.isSeq(sub)) {
        hoistSeqComment(sub);
        sub.items = children;
        toBlock(sub);
      } else putKey(node, 'items', doc.createNode(children));
    } else {
      dropKey(node, 'items');
    }
    nodes.push(node);
  }
  return nodes;
}

function applyEditCategories() {
  const doc = parseDocOrNull(categories.value);
  if (!doc) {
    toast.error(t('designer.badYamlUpdate'));
    return;
  }
  // the buffer could have changed since the modal opened : an alias must never
  // reach the rebuild
  if (catsHaveAlias(doc.contents)) {
    toast.warning(t('designer.aliasNotSupported'));
    return;
  }
  hoistSeqComment(doc.contents);
  const nodes = buildCleanCatNodes(doc, editCats.value);
  if (YAML.isSeq(doc.contents)) toBlock(doc.contents).items = nodes;
  else doc.contents = doc.createNode(nodes);
  categories.value = yamlText(doc);
  showEditCategories.value = false;
}

// Parse a raw yaml sequence: [] when empty, null when unparsable or not a
// sequence (callers must abort then instead of silently wiping the section).
function parseSeqYaml(raw) {
  if (!raw || !raw.trim()) return [];
  try {
    const v = YAML.parse(raw);
    if (v === null || v === undefined) return [];
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// Append one item to a raw yaml sequence, preserving comments/formatting of
// the existing content via the document API (a plain parse+stringify would
// strip in-session hand-typed comments).
function appendToSeqYaml(raw, item) {
  if (!raw || !raw.trim()) return YAML.stringify([item]);
  const doc = YAML.parseDocument(raw);
  toBlock(doc.contents).add(doc.createNode(item));
  return yamlText(doc);
}
// the Add modals can only append to a parsable section (empty is fine) ;
// bad yaml disables Add so the modal can never wipe hand-edited content
const canAddCategories = computed(() => parseSeqYaml(categories.value) !== null);

const hasEditableCategories = computed(() => {
  const v = parsedOrNull(categories.value);
  return Array.isArray(v) && v.length > 0;
});

// ─── the toolbar ──────────────────────────────────────────────────────────────
// a new file and an import (AppKeySection's), and on the YAML tab a category added, or all of them
// edited, in a dialog
const actions = computed(() => {
  const yaml = editorView.value === 'yaml';
  return [
    ...(keySection.value?.actions || []),
    {
      key: 'add',
      run: openAddCategory,
      show: yaml,
      disabled: busyOrTemplated.value || !canAddCategories.value,
      title: t('designer.addCategory'),
    },
    {
      key: 'edit',
      run: openEditCategories,
      show: yaml,
      disabled: busyOrTemplated.value || !hasEditableCategories.value,
      title: t('designer.editCategories'),
    },
  ];
});

// Format, Diff, Download and Revert : the files' own (AppKeySection), for the designer's toolbar
const tools = computed(() => keySection.value?.tools);

defineExpose({ actions, visualEditor, tools });
</script>
<template>
  <AppKeySection ref="keySection" sectionKey="categories">
    <template #preview>
      <!-- Preview : the Forms page's menu, from the categories as they are now -->
      <div class="designer-preview">
        <div class="designer-preview-bar">
          <span class="text-body-secondary small">
            <FaIcon icon="circle-info" class="me-1" />{{ t('designer.menuPreviewHint') }}
          </span>
        </div>
        <div class="designer-menu-preview">
          <AppFormsMenu
            :formConfig="menuPreview"
            :currentCategory="previewCategory"
            preview
            @select="(path) => (previewCategory = path)"
          />
        </div>
      </div>
    </template>
    <template #visual>
      <!-- Visual : the categories as a table, on the same YAML (saved with Save) -->
      <div class="designer-visual">
        <AppCategoriesEditor
          ref="visualEditor"
          v-model="categoriesVisual"
          :readOnly="!(lock && lock.match) || configTemplated || !canDesignForms"
        />
      </div>
    </template>
  </AppKeySection>
  <!-- the section's dialogs, where the designer's own are (pages/designer.vue) -->
  <Teleport defer :to="dialogsTo">
    <!-- Modal - add category -->
    <BsModal v-if="showAddCategory" @close="showAddCategory = false" icon="folder-tree">
      <template #title> {{ t('designer.addCategory') }} </template>
      <template #default>
        <BsInput
          :isFloating="false"
          v-model="newCatName"
          :label="t('designer.categoryName')"
          icon="heading"
          :placeholder="t('designer.categoryNamePlaceholder')"
          class="mb-3"
        />
        <BsInput
          v-if="parentCatOptions.length > 1"
          :isFloating="false"
          type="select"
          icon="folder-tree"
          v-model="newCatParent"
          :values="parentCatOptions"
          valueKey="value"
          labelKey="label"
          :label="t('designer.parentCategory')"
          class="mb-3"
        />
        <div class="fw-semibold mb-2">{{ t('designer.chooseIcon') }}</div>
        <div class="d-flex align-items-center gap-2 mb-3 p-2 rounded" style="background: var(--bs-tertiary-bg)">
          <FaIcon :icon="newCatIcon" size="2x" />
          <span class="text-muted">{{ newCatIcon }}</span>
        </div>
        <BsInput
          :isFloating="false"
          v-model="catIconSearch"
          :label="t('designer.searchIcons')"
          icon="magnifying-glass"
          :placeholder="t('common.search')"
          class="mb-2"
        />
        <div class="icon-grid">
          <div
            v-for="ic in filteredCatIcons"
            :key="'caticon-' + ic"
            class="icon-cell"
            :class="{ 'icon-selected': newCatIcon === ic }"
            role="button"
            :title="ic"
            @click="newCatIcon = ic"
          >
            <FaIcon :icon="ic" size="xl" />
            <small class="icon-label">{{ ic }}</small>
          </div>
        </div>
        <div v-if="filteredCatIcons.length === 0" class="text-muted text-center py-3">
          {{ t('designer.noIconsFound') }}
        </div>
      </template>
      <template #footer>
        <BsButton icon="plus" @click="doAddCategory()">{{ t('designer.addCategory') }}</BsButton>
      </template>
    </BsModal>

    <!-- Modal - edit categories -->
    <BsModal v-if="showEditCategories" @close="showEditCategories = false" icon="folder-tree">
      <template #title> {{ t('designer.editCategories') }} </template>
      <template #default>
        <div v-if="editCats.length === 0" class="text-muted text-center py-3">{{ t('designer.noCategories') }}</div>
        <!-- a form references a category by its PATH, so a move or a rename leaves
             those forms pointing at something that is no longer there -->
        <div v-if="editCatMovedPaths.length > 0" class="alert alert-warning py-2" role="alert">
          {{ t('settings.settingsPage.categoryPathsChanged', { paths: editCatMovedPaths.join(', ') }) }}
        </div>
        <div
          v-for="(row, idx) in flatEditCats"
          :key="'editcat-' + idx"
          class="d-flex align-items-end gap-2 mb-2"
          :style="{ paddingLeft: row.depth * 1 + 'rem' }"
        >
          <FaIcon
            v-if="row.depth > 0"
            icon="level-up-alt"
            class="text-muted fa-rotate-90 flex-shrink-0"
            style="font-size: 0.75rem; margin-bottom: 0.75rem"
          />
          <div class="flex-shrink-0">
            <label v-if="idx === 0" class="form-label fw-bold">{{ t('designer.categoryIcon') }}</label>
            <!-- the icon chosen before its dropdown, as the input-group icon of every dialog's
                 field : clicked, it opens the icon grid -->
            <div class="input-group" style="width: 14.5rem">
              <span
                :role="isDefaultEditCat(row.cat, row.depth) ? undefined : 'button'"
                class="input-group-text"
                :class="{ 'border-primary': editCatIconIdx === idx }"
                :title="t('designer.chooseIcon')"
                @click="editCatPickIcon(idx)"
              >
                <FaIcon :fixedwidth="true" :icon="row.cat.icon" />
              </span>
              <select class="form-select" v-model="row.cat.icon" :disabled="isDefaultEditCat(row.cat, row.depth)">
                <option v-for="ic in availableIcons" :key="'selicon-' + idx + '-' + ic" :value="ic">{{ ic }}</option>
              </select>
            </div>
          </div>
          <div class="flex-grow-1">
            <label v-if="idx === 0" class="form-label fw-bold">{{ t('designer.categoryName') }}</label>
            <div class="input-group">
              <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="heading" /></span>
              <input
                type="text"
                class="form-control"
                v-model="row.cat.name"
                :disabled="isDefaultEditCat(row.cat, row.depth)"
              />
            </div>
          </div>
          <!-- the schema pins the Default category : no rename, no restyle, no
               delete and no subcategories (same rule as the settings page) -->
          <template v-if="!isDefaultEditCat(row.cat, row.depth)">
            <!-- reorganize : indent makes the row above the parent, outdent lifts it
                 back out. Greyed instead of hidden so the row does not reshuffle. -->
            <span
              :role="canMoveUp(editCats, row.cat) ? 'button' : undefined"
              class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border"
              :class="canMoveUp(editCats, row.cat) ? 'border-secondary' : 'border-secondary-subtle opacity-50'"
              style="width: 2.5rem; height: calc(2.25rem + 2px)"
              @click="canMoveUp(editCats, row.cat) && editCatMove(moveCategoryUp, row.cat)"
              :title="t('designer.moveUp')"
            >
              <font-awesome-icon icon="chevron-up" style="color: var(--bs-secondary)" />
            </span>
            <span
              :role="canMoveDown(editCats, row.cat) ? 'button' : undefined"
              class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border"
              :class="canMoveDown(editCats, row.cat) ? 'border-secondary' : 'border-secondary-subtle opacity-50'"
              style="width: 2.5rem; height: calc(2.25rem + 2px)"
              @click="canMoveDown(editCats, row.cat) && editCatMove(moveCategoryDown, row.cat)"
              :title="t('designer.moveDown')"
            >
              <font-awesome-icon icon="chevron-down" style="color: var(--bs-secondary)" />
            </span>
            <span
              :role="canIndent(editCats, row.cat) ? 'button' : undefined"
              class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border"
              :class="canIndent(editCats, row.cat) ? 'border-secondary' : 'border-secondary-subtle opacity-50'"
              style="width: 2.5rem; height: calc(2.25rem + 2px)"
              @click="canIndent(editCats, row.cat) && editCatMove(indentCategory, row.cat)"
              :title="t('settings.settingsPage.indentCategory')"
            >
              <font-awesome-icon icon="indent" style="color: var(--bs-secondary)" />
            </span>
            <span
              :role="canOutdent(editCats, row.cat) ? 'button' : undefined"
              class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border"
              :class="canOutdent(editCats, row.cat) ? 'border-secondary' : 'border-secondary-subtle opacity-50'"
              style="width: 2.5rem; height: calc(2.25rem + 2px)"
              @click="canOutdent(editCats, row.cat) && editCatMove(outdentCategory, row.cat)"
              :title="t('settings.settingsPage.outdentCategory')"
            >
              <font-awesome-icon icon="outdent" style="color: var(--bs-secondary)" />
            </span>
            <span
              role="button"
              class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border border-secondary"
              style="width: 2.5rem; height: calc(2.25rem + 2px)"
              @click="editCatAddSub(row.cat)"
              :title="t('designer.addSubcategory')"
            >
              <font-awesome-icon icon="plus" style="color: var(--bs-secondary)" />
            </span>
            <span
              role="button"
              class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border border-danger"
              style="width: 2.5rem; height: calc(2.25rem + 2px)"
              @click="editCatRemove(row.cat)"
              :title="t('common.delete')"
            >
              <font-awesome-icon icon="trash" style="color: var(--bs-danger)" />
            </span>
          </template>
          <span
            v-else
            class="badge bg-secondary-subtle text-muted d-flex align-items-center flex-shrink-0"
            style="height: calc(2.25rem + 2px)"
            >{{ t('settings.settingsPage.requiredItem') }}</span
          >
        </div>
        <div v-if="editCatIconIdx !== null" class="mt-2 p-3 rounded" style="background: var(--bs-tertiary-bg)">
          <div class="fw-semibold mb-2">
            {{ t('designer.chooseIcon') }}: {{ flatEditCats[editCatIconIdx]?.cat?.name || '' }}
          </div>
          <BsInput
            :isFloating="false"
            v-model="editCatIconSearch"
            :label="t('designer.searchIcons')"
            icon="magnifying-glass"
            :placeholder="t('common.search')"
            class="mb-2"
          />
          <div class="icon-grid">
            <div
              v-for="ic in filteredEditCatIcons"
              :key="'ecicon-' + ic"
              class="icon-cell"
              :class="{ 'icon-selected': flatEditCats[editCatIconIdx]?.cat?.icon === ic }"
              role="button"
              :title="ic"
              @click="editCatSelectIcon(editCatIconIdx, ic)"
            >
              <FaIcon :icon="ic" size="xl" />
              <small class="icon-label">{{ ic }}</small>
            </div>
          </div>
          <div v-if="filteredEditCatIcons.length === 0" class="text-muted text-center py-3">
            {{ t('designer.noIconsFound') }}
          </div>
        </div>
      </template>
      <template #footer>
        <BsButton icon="check" @click="applyEditCategories()">{{ t('common.apply') }}</BsButton>
      </template>
    </BsModal>
  </Teleport>
</template>
<style lang="scss" scoped>
/* the editor, the line to drag and the explorer, as every section of the designer's (and the
   icon grids of its dialogs) */
@use '@/styles/designer';
</style>
