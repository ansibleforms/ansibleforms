<script setup>
/******************************************************************/
/*                                                                */
/*  The line on a left menu's right edge : dragged, it sizes      */
/*  every left menu (config/sidebar.js sidebarWidth) ; a double   */
/*  click puts back the width for everyone. Placed in the menu,   */
/*  which is positioned (sticky or relative).                     */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { sidebarWidth, sidebarWidthAfterDrag, resetSidebarWidth } from '@/config/sidebar';

const { t } = useI18n();

/**
 * Drags the menu's edge : the width follows the mouse until it is released.
 *
 * Args:
 *   e (MouseEvent): the press on the line.
 */
function startResize(e) {
  e.preventDefault();
  const startX = e.clientX;
  const startRem = sidebarWidth.value;
  const remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  // step 1 : the width follows the mouse
  const onMove = (ev) => {
    sidebarWidth.value = sidebarWidthAfterDrag(startRem, ev.clientX - startX, remPx);
  };
  // step 2 : released, the page as it was
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

/** Puts back the width for everyone : the user's own is forgotten. */
function reset() {
  resetSidebarWidth();
}
</script>
<template>
  <div class="af-sidebar-resize" :title="t('common.resizeMenu')" @mousedown="startResize" @dblclick="reset"></div>
</template>
<style lang="scss" scoped>
@use '@/styles/resizeLine' as *;

.af-sidebar-resize {
  position: absolute;
  top: 0;
  bottom: 0;
  right: -0.25rem;
  width: 0.5rem;
  z-index: 5;
  @include resize-line;
}
/* one column : the menu takes the page's width, nothing to drag */
@media (max-width: 767.98px) {
  .af-sidebar-resize {
    display: none;
  }
}
</style>
