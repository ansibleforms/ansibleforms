<script setup>
/******************************************************************/
/*                                                                */
/*  A Designer section's file explorer, the one every section     */
/*  shows beside its editor (the forms, the categories and the    */
/*  constants, the playbooks, vars files and inventories, the     */
/*  RTE images) : its header (the > that folds it away, its       */
/*  title, Collapse all, the search and the section's New         */
/*  buttons), the search box, and its rows. A folder row is drawn */
/*  here ; every other row (a file, a form, an image) is the      */
/*  section's own, in the row slot, with its marks and actions.   */
/*  It goes inside AppExplorerColumn ; its look is               */
/*  styles/fileExplorer.scss, the rows of the slots included.     */
/*                                                                */
/*  @props:                                                       */
/*      explorer: Object - its folding and search                 */
/*         (composables/useExplorer.js)                           */
/*      rows: Array - its rows (lib/fileTree.js), each with a     */
/*         unique key ; a folder's open says it shows its content */
/*      title: String - the header's title ; File explorer by     */
/*         default                                                */
/*      titleTip: String - the title's tooltip (none by default)  */
/*      allCollapsed: Boolean - every row Collapse all folds is   */
/*         folded : its double chevron unfolds                    */
/*      collapseAll: Boolean - Collapse all shows (by default)    */
/*      newFolder: Boolean - the header's New folder shows        */
/*      newFile: Boolean - the header's New file shows            */
/*      newDisabled: String - why New folder and New file wait    */
/*         (their tooltip) : both greyed out, a click does        */
/*         nothing ; '' (by default) : both work                  */
/*      even: Boolean - every row as tall as one with buttons     */
/*      indent: Number - rem added to every folder row's left     */
/*                                                                */
/*  @emit:                                                        */
/*      toggleAll: Collapse all clicked                           */
/*      newFolder: New folder clicked                             */
/*      newFile: New file clicked                                 */
/*      folderMenu: a folder row right-clicked (event, row)       */
/*                                                                */
/*  @slots:                                                       */
/*      actions: the header's other buttons, last (after New     */
/*         folder and New file)                                   */
/*      before: above the rows (a warning)                        */
/*      folder-icon: a folder's icon ({ row }) ; the yellow       */
/*         folder by default                                      */
/*      folder-actions: a folder row's buttons ({ row })          */
/*      row: every row that is not a folder ({ row, index })      */
/*      after: under the rows (a message when there is none)      */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { explorerFolded } from '@/config/fileExplorer';

const { t } = useI18n();
const props = defineProps({
  explorer: { type: Object, required: true },
  rows: { type: Array, required: true },
  title: { type: String, default: '' },
  titleTip: { type: String, default: '' },
  allCollapsed: { type: Boolean, default: false },
  collapseAll: { type: Boolean, default: true },
  newFolder: { type: Boolean, default: false },
  newFile: { type: Boolean, default: false },
  // why New folder and New file wait ('' : they work) : greyed out, this as their tooltip
  newDisabled: { type: String, default: '' },
  even: { type: Boolean, default: false },
  indent: { type: Number, default: 0 },
});
const emit = defineEmits(['toggleAll', 'newFolder', 'newFile', 'folderMenu']);

// the explorer's state, by name in the template : the explorer given never changes, so its refs
// are taken once (the box's ref binds to its searchInput)
const { toggle, searching, filter, searchInput, toggleSearch, clearSearch } = props.explorer;

/**
 * Emits a header New button's click, unless the section says they wait (newDisabled).
 *
 * Args:
 *   name (string): 'newFolder' or 'newFile'.
 */
function clickNew(name) {
  if (props.newDisabled) return;
  emit(name);
}
</script>

<template>
  <div class="file-tree-panel" :class="{ 'file-tree-even': even }">
    <div class="file-tree-header d-flex justify-content-between align-items-center">
      <!-- its heading on one line, cut with an ellipsis when narrow -->
      <span class="d-flex align-items-center min-w-0" :title="titleTip || undefined">
        <!-- > folds it away -->
        <span
          role="button"
          class="tree-add-btn me-2"
          :title="t('designer.files.hideExplorer')"
          @click="explorerFolded = true"
          ><FaIcon icon="chevron-right"
        /></span>
        <span class="text-truncate">{{ title || t('designer.fileExplorer') }}</span>
      </span>
      <span class="d-flex gap-2">
        <span
          v-if="collapseAll"
          role="button"
          class="tree-add-btn"
          @click="emit('toggleAll')"
          :title="allCollapsed ? t('designer.expandAll') : t('designer.collapseAll')"
          ><FaIcon :icon="allCollapsed ? 'angles-down' : 'angles-up'"
        /></span>
        <span role="button" class="tree-add-btn" @click="toggleSearch()" :title="t('designer.search')"
          ><FaIcon icon="magnifying-glass"
        /></span>
        <!-- New folder and New file : greyed out while the section says they wait (newDisabled) -->
        <span
          v-if="newFolder"
          role="button"
          class="tree-add-btn"
          :class="{ 'tree-btn-disabled': newDisabled }"
          :aria-disabled="newDisabled ? 'true' : undefined"
          @click="clickNew('newFolder')"
          :title="newDisabled || t('designer.newFolder')"
          ><FaIcon icon="folder"
        /></span>
        <span
          v-if="newFile"
          role="button"
          class="tree-add-btn"
          :class="{ 'tree-btn-disabled': newDisabled }"
          :aria-disabled="newDisabled ? 'true' : undefined"
          @click="clickNew('newFile')"
          :title="newDisabled || t('designer.newFile')"
          ><FaIcon icon="file"
        /></span>
        <!-- the section's own buttons, last -->
        <slot name="actions" />
      </span>
    </div>
    <div v-if="searching" class="tree-search-bar">
      <div class="tree-search-box">
        <input
          ref="searchInput"
          v-model="filter"
          type="text"
          class="form-control form-control-sm"
          :placeholder="t('common.search')"
          @keydown.esc="clearSearch()"
        />
        <button
          v-if="filter"
          type="button"
          class="tree-search-clear"
          :title="t('common.clear')"
          :aria-label="t('common.clear')"
          @click="clearSearch()"
        >
          <FaIcon icon="xmark" />
        </button>
      </div>
    </div>
    <div class="file-tree-content">
      <slot name="before" />
      <template v-for="(row, index) in rows" :key="row.key">
        <!-- a folder : its chevron and its icon say whether it is open, a click folds it -->
        <div
          v-if="row.type === 'folder'"
          class="d-flex justify-content-between align-items-center py-1 tree-node"
          role="button"
          :style="{ paddingLeft: row.depth * 1.25 + indent + 'rem' }"
          @click="toggle(row.key)"
          @contextmenu="emit('folderMenu', $event, row)"
        >
          <span class="d-flex align-items-center min-w-0">
            <FaIcon
              :icon="row.open ? 'chevron-down' : 'chevron-right'"
              class="me-1 flex-shrink-0 tree-chevron"
              size="xs"
            />
            <slot name="folder-icon" :row="row">
              <FaIcon :icon="row.open ? 'folder-open' : 'folder'" class="tree-folder-icon me-2 flex-shrink-0" />
            </slot>
            <span class="text-truncate" :title="row.title ?? row.name">{{ row.name }}</span>
          </span>
          <slot name="folder-actions" :row="row" />
        </div>
        <slot v-else name="row" :row="row" :index="index" />
      </template>
      <slot name="after" />
    </div>
  </div>
</template>
