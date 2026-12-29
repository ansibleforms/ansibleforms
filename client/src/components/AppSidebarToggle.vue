<script setup>
/******************************************************************/
/*                                                                */
/*  The header's menu button, before the logo : it hides and      */
/*  shows the left menus (config/sidebar.js sidebarHidden). Three */
/*  lines ; hovered, they turn into an arrow to what a click does */
/*  : to the left while the menu shows (hide it), to the right    */
/*  while it is hidden (show it). The lines and their arrow are   */
/*  PatternFly's hamburger button (Button isHamburger, its        */
/*  hamburger-icon paths and timing), as Ascender's header has.   */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { sidebarHidden } from '@/config/sidebar';

const { t } = useI18n();
</script>
<template>
  <button
    type="button"
    class="af-burger"
    :class="sidebarHidden ? 'af-burger-expand' : 'af-burger-collapse'"
    :aria-expanded="sidebarHidden ? 'false' : 'true'"
    :title="sidebarHidden ? t('common.showMenu') : t('common.hideMenu')"
    :aria-label="sidebarHidden ? t('common.showMenu') : t('common.hideMenu')"
    @click="sidebarHidden = !sidebarHidden"
  >
    <svg viewBox="0 0 10 10" width="1em" height="1em" aria-hidden="true">
      <path class="af-burger-top" d="M-0.5,1 L10.5,1" />
      <path class="af-burger-middle" d="M-0.5,5 L10.5,5" />
      <path class="af-burger-arrow" d="M-0.5,5 L-0.5,5 L-0.5,5" />
      <path class="af-burger-bottom" d="M10.5,9 L-0.5,9" />
    </svg>
  </button>
</template>
<style lang="scss" scoped>
// PatternFly's hamburger : the lines as they rest, the arrow's lines on hover, and how they move ;
// the size of the header's other icons (each line about 22px long, 2.4px thick)
.af-burger {
  --af-burger-top: path('M-0.5,1 L10.5,1');
  --af-burger-arrow: path('M-0.5,5 L-0.5,5 L-0.5,5');
  --af-burger-bottom: path('M10.5,9 L-0.5,9');
  --af-burger-scale: 1;
  display: none;
  align-items: center;
  justify-content: center;
  // whole when the header is short of room : the labels give way, not the button
  flex-shrink: 0;
  width: 2.25rem;
  height: 2.25rem;
  // closer to the window's edge than the header's own padding (2.5rem) : the lines start where the
  // left menu's icons do
  margin-left: -0.7rem;
  margin-right: 1.625rem;
  padding: 0;
  border: 0;
  border-radius: var(--bs-border-radius);
  background: transparent;
  color: var(--bs-body-color);
  font-size: 1.125rem;
  cursor: pointer;
  &:hover,
  &:focus-visible {
    background-color: var(--bs-secondary-bg);
    --af-burger-top: path('M5,1 L10.5,1');
    --af-burger-arrow: path('M1.5,7 L-0.5,5 L1.5,3');
    --af-burger-bottom: path('M10.5,9 L5,9');
  }
  // the menu hidden : the arrow points right, where it comes back from
  &.af-burger-expand:hover,
  &.af-burger-expand:focus-visible {
    --af-burger-scale: -1;
  }
  svg {
    scale: var(--af-burger-scale) 1;
    // the lines' round ends reach past the drawing's box
    overflow: visible;
  }
  path {
    fill: none;
    stroke: currentcolor;
    stroke-width: 1.35;
    stroke-linecap: round;
    stroke-linejoin: round;
    transition: d 0.25s cubic-bezier(0, 0, 0.2, 1);
  }
  .af-burger-top {
    d: var(--af-burger-top);
  }
  .af-burger-arrow {
    d: var(--af-burger-arrow);
  }
  .af-burger-bottom {
    d: var(--af-burger-bottom);
  }
  // one column : the menu sits above the page, nothing to hide
  @media (min-width: 768px) {
    display: inline-flex;
  }
  // a tablet : closer to the logo, the room for the labels
  @media (max-width: 991.98px) {
    margin-right: 0.75rem;
  }
}
// the color theme's header is the colour picked : the lines white, as its links, and their hover
:global([data-bs-theme='color'] .af-burger) {
  color: #fff;
}
:global([data-bs-theme='color'] .af-burger:hover),
:global([data-bs-theme='color'] .af-burger:focus-visible) {
  background-color: var(--af-navbar-hover-bg);
}
</style>
