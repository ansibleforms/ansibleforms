<script setup>
/******************************************************************/
/*                                                                */
/*  The line between a designer section's editor and its file     */
/*  explorer : dragged, it sizes the explorer (useExplorerResize) */
/*  ; with the explorer folded away (config/fileExplorer.js       */
/*  explorerFolded), the chevron that brings it back, in the      */
/*  explorer's place. The section shows its explorer while it is  */
/*  not folded.                                                   */
/*                                                                */
/*  @emit:                                                        */
/*      resize: the press on the line (MouseEvent)                */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { explorerFolded } from '@/config/fileExplorer';

const emit = defineEmits(['resize']);
const { t } = useI18n();
</script>
<template>
  <div class="af-explorer-resize" @mousedown="!explorerFolded && emit('resize', $event)"></div>
  <!-- folded away : only its < remains, to bring it back -->
  <div v-if="explorerFolded" class="af-explorer-folded">
    <span role="button" class="tree-add-btn" :title="t('designer.files.showExplorer')" @click="explorerFolded = false"
      ><FaIcon icon="chevron-left"
    /></span>
  </div>
</template>
<style lang="scss" scoped>
.af-explorer-resize {
  cursor: col-resize;
  align-self: stretch;
  // matches the editor column's own top offset, which is the 0.5rem bottom margin
  // of the empty <label> BsInput renders above the ace box - so the handle, the
  // tree and the editor all start on the same line
  margin-top: 0.5rem;
  position: relative;
  &::after {
    content: '';
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    top: 0;
    bottom: 0;
    width: 2px;
    border-radius: 1px;
    background: transparent;
    transition: background 0.15s;
  }
  &:hover::after {
    background: var(--bs-border-color);
  }
}
.af-explorer-folded {
  margin-top: 0.5rem;
  display: flex;
  justify-content: center;
}
/* one column (the designer's breakpoint) : nothing to drag */
@media (max-width: 991.98px) {
  .af-explorer-resize {
    display: none;
  }
}
</style>
