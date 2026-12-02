<script>
// ------------------------------------------------------------------
// the placeholders on screen, shared by every AppSkeleton : how many show, on which page, and
// when the last one went. A page that loads in steps (its title, then its record) swaps one
// for the next in the same moment : the next shows at once instead of waiting its delay again
// ------------------------------------------------------------------
const seen = { visible: 0, path: null, at: 0 };
// how long after the last one went the next one still follows it, in milliseconds
const FOLLOW_MS = 400;

/**
 * Whether placeholders show, or just went, on this page.
 *
 * Args:
 *   path (string): the page's address.
 *
 * Returns:
 *   boolean: true when a new placeholder takes over from one on screen.
 */
function followsShown(path) {
  return seen.path === path && (seen.visible > 0 || Date.now() - seen.at < FOLLOW_MS);
}
</script>

<script setup>
/******************************************************************/
/*                                                                */
/*  A page's content while it loads, as grey placeholders         */
/*                                                                */
/*  The shape of what comes (the forms' tiles, a table's rows, a  */
/*  record's fields, a job's output) in grey bars with a light    */
/*  shimmer, in place of a spinner : the page's layout is already */
/*  there, and the real content takes the same spot. The colours  */
/*  are the theme's (light, dark, colour) ; the shimmer stops for */
/*  a user who asks the system for reduced motion.                */
/*                                                                */
/*  Nothing shows for a short moment first (delay) : the space is */
/*  kept, so a page that loads fast never flashes its placeholders*/
/*  ; one that takes longer shows them, in the same spot. Once    */
/*  placeholders show on a page, the next ones of the same page   */
/*  show at once (the title read, then the record) : they follow  */
/*  each other without a blank moment between.                    */
/*                                                                */
/*  @props:                                                       */
/*      shape: String - the shape of what comes :                 */
/*             'tiles'  the forms page's grid of tiles            */
/*             'table'  a list : its header and rows              */
/*             'lines'  text                                      */
/*             'form'   fields : a label over each field (a form, */
/*                      a record's tab, a settings page)          */
/*             'detail' label and value rows (a profile, checks)  */
/*             'facts'  a job's heading and its framed facts      */
/*             'output' a job's output panel : its toolbar, then  */
/*                      numbered lines                            */
/*             'graph'  a workflow job's graph panel : its        */
/*                      toolbar, then the graph's room (height),  */
/*                      count nodes in a row in its middle        */
/*             'editor' lines beside a gutter (the designer, the  */
/*                      server log)                               */
/*             'section' a designer section : its editor's lines  */
/*                      (count) and, on its right, its file       */
/*                      explorer's heading and rows, sized as the */
/*                      section's own (toolbar : its toolbar's    */
/*                      buttons above)                            */
/*             'tabs'   a row of tabs, the first one open         */
/*             'inline' one bar in a line of text (a title that   */
/*                      is not known yet)                         */
/*             'badge'  a left menu's count, a grey pill (its     */
/*                      number not known yet)                     */
/*             'buttons' a page's buttons on its title line, each */
/*                      as tall as a button : the line keeps its  */
/*                      height (and its wrap) until they come     */
/*             'login'  the sign-in card's form : the username    */
/*                      and password fields, Sign in, then count  */
/*                      single sign-on buttons (none : 0)         */
/*             'sso'    the single sign-on part alone : the "or"  */
/*                      divider and count buttons                 */
/*      count: Number - how many tiles, rows, fields, lines...    */
/*      delay: Number - milliseconds before anything shows (0 :   */
/*             at once, as the start-up screen)                   */
/*      width: String - the bar's width, for 'inline'             */
/*      height: Number - the graph's room in pixels, for 'graph'  */
/*              (lib/workflowLayout.js workflowViewportHeight)    */
/*      toolbar: Boolean - for 'section' : its toolbar's row of   */
/*              buttons above (the designer's own while it reads  */
/*              its configuration)                                */
/*      columns: String - for 'section' : its editor's, its line's */
/*              and its explorer's widths (config/fileExplorer.js */
/*              explorerColumns) ; none : as a section opens      */
/*      widths: Array - the buttons' widths in pixels, for        */
/*              'buttons' (as their labels make them), 'search'   */
/*              for a table's search box ; none : count buttons   */
/*              of usual widths. For 'tabs' : each tab's word's   */
/*              width in pixels ; none : usual widths             */
/*                                                                */
/*  The fields of 'form' are at most 40rem wide, as the settings  */
/*  pages' ; --af-sk-field-max on a parent changes it (a form's   */
/*  fields take the whole card : none).                           */
/*                                                                */
/******************************************************************/

import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { useI18n } from 'vue-i18n';
import { EXPLORER_WIDTH, explorerColumns, explorerFolded } from '@/config/fileExplorer';

// INIT

const { t } = useI18n();

// PROPS

const props = defineProps({
  shape: { type: String, default: 'lines' },
  count: { type: Number, default: 6 },
  delay: { type: Number, default: 150 },
  width: { type: String, default: '8em' },
  height: { type: Number, default: 194 },
  widths: { type: Array, default: null },
  toolbar: { type: Boolean, default: false },
  columns: { type: String, default: '' },
});

// ------------------------------------------------------------------
// the delay : hidden (its space kept) until it passed, unless placeholders already show on
// this page (seen) - then at once
// ------------------------------------------------------------------
const path = window.location.pathname;
const shown = ref(props.delay <= 0 || followsShown(path));
let timer = null;
let counted = false;
// shown : counted as on screen, for the placeholders that come next on the page
function show() {
  shown.value = true;
  counted = true;
  seen.visible++;
  seen.path = path;
}
onMounted(() => {
  if (shown.value) show();
  else timer = setTimeout(show, props.delay);
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  if (!counted) return;
  seen.visible--;
  seen.at = Date.now();
});

// ------------------------------------------------------------------
// the bars' widths : uneven, as real text is, the same on every load
// ------------------------------------------------------------------
const WIDTHS = ['72%', '48%', '85%', '60%', '38%', '66%', '54%', '78%'];
const share = (i) => WIDTHS[i % WIDTHS.length];
// a label is a word or two : a width in rem rather than a share of the row
const LABELS = ['7rem', '10rem', '6rem', '9rem', '12rem', '8rem', '5.5rem', '11rem'];
const label = (i) => LABELS[i % LABELS.length];
// a tab's word : its width in pixels when given (widths, as its label makes it), else a usual one
const tabWidth = (i) => (props.widths?.[i - 1] ? `${props.widths[i - 1]}px` : label(i + 5));
// a title line's buttons : Save last, Delete before it, the page's own actions first (Test
// connection, Change password) wider
const button = (i) => (i === props.count ? '5.5rem' : i === props.count - 1 ? '6.5rem' : '10.5rem');
// each a width in pixels, or 'search' : a table's search box (20rem, down to 10rem)
const buttonWidths = computed(() =>
  props.widths
    ? props.widths.map((w) => (w === 'search' ? 'search' : `${w}px`))
    : Array.from({ length: props.count }, (_, i) => button(i + 1)),
);
// a code line's indent, in steps of two characters : the nesting of yaml
const INDENTS = [0, 1, 1, 2, 2, 2, 1, 2, 3, 3, 1, 0, 1, 1, 2, 2];
const indent = (i) => `${INDENTS[i % INDENTS.length] * 1.5}rem`;

// a designer section : its grid as the section lays it out (its explorer's width, folded or not),
// a toolbar's icon buttons, its explorer's rows nested as files in folders
const sectionColumns = computed(() => props.columns || explorerColumns(EXPLORER_WIDTH.start));
// a designer section's toolbar : as many buttons as its own (19, a form's YAML), each as wide
// (measured on the page : 46px wide, 38px high, 4px apart)
const TOOLBAR_BUTTONS = 19;
const TREE_ROWS = 9;
const TREE_DEPTHS = [0, 1, 2, 2, 1, 2, 2, 2, 1];
const treeIndent = (i) => `${0.75 + TREE_DEPTHS[(i - 1) % TREE_DEPTHS.length] * 1.25}rem`;

// 'inline' and 'badge' sit in a line of text (a title, a menu entry) : a span, the others a block
const inline = computed(() => ['inline', 'badge'].includes(props.shape));
</script>

<template>
  <component
    :is="inline ? 'span' : 'div'"
    class="af-skeleton"
    :class="[`af-skeleton-${shape}`, { 'af-sk-waiting': !shown }]"
    role="status"
    aria-busy="true"
  >
    <span class="visually-hidden">{{ t('common.loading') }}</span>
    <!-- a word of a title : one bar, as tall as the text's small letters -->
    <span v-if="shape === 'badge'" class="af-sk af-sk-badge"></span>
    <span v-else-if="inline" class="af-sk af-sk-inline" :style="{ width }"></span>
    <!-- the forms page : its grid of tiles, an icon square and two lines in each -->
    <div v-else-if="shape === 'tiles'" class="row align-content-stretch g-4">
      <div v-for="i in count" :key="i" class="col-md-6 col-lg-4 col-xxl-3">
        <div class="card h-100 p-4">
          <div class="d-flex gap-3">
            <div class="af-sk af-sk-icon"></div>
            <div class="flex-grow-1">
              <div class="af-sk af-sk-title" :style="{ width: share(i) }"></div>
              <div class="af-sk af-sk-line"></div>
              <div class="af-sk af-sk-line" :style="{ width: share(i + 3) }"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <!-- a list : the frame of its table, the header, then rows of three cells -->
    <div v-else-if="shape === 'table'" class="af-sk-table">
      <div class="af-sk-row af-sk-head">
        <div class="af-sk af-sk-cell" style="width: 18%"></div>
        <div class="af-sk af-sk-cell" style="width: 12%"></div>
        <div class="af-sk af-sk-cell" style="width: 26%"></div>
      </div>
      <div v-for="i in count" :key="i" class="af-sk-row">
        <div class="af-sk af-sk-cell" :style="{ width: `calc(${share(i)} * 0.28)` }"></div>
        <div class="af-sk af-sk-cell" :style="{ width: `calc(${share(i + 2)} * 0.18)` }"></div>
        <div class="af-sk af-sk-cell" :style="{ width: `calc(${share(i + 5)} * 0.45)` }"></div>
      </div>
    </div>
    <!-- fields : a label, the field under it, as BsInput lays them out -->
    <div v-else-if="shape === 'form'">
      <div v-for="i in count" :key="i" class="af-sk-field">
        <div class="af-sk af-sk-label" :style="{ width: label(i) }"></div>
        <div class="af-sk af-sk-input"></div>
      </div>
    </div>
    <!-- label and value rows : the label in a column of its own, a line between the rows -->
    <div v-else-if="shape === 'detail'">
      <div v-for="i in count" :key="i" class="af-sk-pair">
        <div class="af-sk-pair-label">
          <div class="af-sk af-sk-cell" :style="{ width: label(i) }"></div>
        </div>
        <div class="af-sk af-sk-cell af-sk-pair-value" :style="{ width: `calc(${share(i + 1)} * 0.6)` }"></div>
      </div>
    </div>
    <!-- a job at a glance : its name and two pills, then its facts in a framed grid -->
    <div v-else-if="shape === 'facts'" class="af-sk-facts-wrap">
      <div class="af-sk-heading">
        <div class="af-sk af-sk-heading-title"></div>
        <div class="af-sk af-sk-pill"></div>
        <div class="af-sk af-sk-pill"></div>
      </div>
      <div class="af-sk-facts">
        <div v-for="i in count" :key="i" class="af-sk-fact">
          <div class="af-sk af-sk-fact-label" :style="{ width: label(i + 2) }"></div>
          <div class="af-sk af-sk-cell" :style="{ width: share(i) }"></div>
        </div>
      </div>
    </div>
    <!-- an output : its panel, the toolbar on top, then numbered lines in a gutter -->
    <!-- a job's output : its panel as the page draws it (measured) - the toolbar, 46px, its title
         and its six buttons (Apply filter, Show extravars, Show artifacts, Hosts and tasks, Copy,
         Download : 155 by 33, 8px apart), the run's first line, then the playbook's section head,
         46px, its name, count and status, its two buttons (Copy, Download : 151 by 33), then its
         lines -->
    <div v-else-if="shape === 'output'" class="af-sk-panel af-sk-output">
      <div class="af-sk-out-bar">
        <div class="af-sk af-sk-cell" style="width: 9rem"></div>
        <span v-for="i in 6" :key="i" class="af-sk af-sk-out-btn" :class="{ 'ms-auto': i === 1 }"></span>
      </div>
      <div class="af-sk-lines af-sk-out-first">
        <div class="af-sk-code">
          <div class="af-sk-gutter"><div class="af-sk af-sk-number"></div></div>
          <div class="af-sk af-sk-mono" style="width: 22rem"></div>
        </div>
      </div>
      <div class="af-sk-out-bar af-sk-out-section">
        <div class="af-sk af-sk-cell" style="width: 14rem"></div>
        <span
          v-for="i in 2"
          :key="i"
          class="af-sk af-sk-out-btn af-sk-out-btn-sm"
          :class="{ 'ms-auto': i === 1 }"
        ></span>
      </div>
      <div class="af-sk-lines">
        <div v-for="i in count" :key="i" class="af-sk-code">
          <div class="af-sk-gutter"><div class="af-sk af-sk-number"></div></div>
          <div class="af-sk af-sk-mono" :style="{ width: `calc(${share(i * 3)} * 0.9)` }"></div>
        </div>
      </div>
    </div>
    <!-- a workflow's graph : its panel, the toolbar on top (its title, its legend and zoom), then
         the graph's room with a row of nodes in its middle, as tall as the graph will be -->
    <div v-else-if="shape === 'graph'" class="af-sk-panel af-sk-graph">
      <div class="af-sk-toolbar af-sk-graph-toolbar">
        <div class="af-sk af-sk-cell" style="width: 9rem"></div>
        <div class="af-sk af-sk-cell ms-auto" style="width: 12rem"></div>
        <div class="af-sk af-sk-cell" style="width: 7rem"></div>
      </div>
      <div class="af-sk-graph-area" :style="{ height: `${height}px` }">
        <div class="af-sk af-sk-graph-start"></div>
        <div v-for="i in count" :key="i" class="af-sk af-sk-graph-node"></div>
      </div>
    </div>
    <!-- code : a gutter of line numbers, the lines indented as yaml nests -->
    <div v-else-if="shape === 'editor'" class="af-sk-editor af-sk-lines">
      <div v-for="i in count" :key="i" class="af-sk-code">
        <div class="af-sk-gutter"><div class="af-sk af-sk-number"></div></div>
        <div class="af-sk af-sk-mono" :style="{ marginLeft: indent(i), width: `calc(${share(i * 5)} * 0.55)` }"></div>
      </div>
    </div>
    <!-- a designer section : its toolbar's buttons, then its editor and, on its right, its file
         explorer (the line between them, the explorer folded away), as the section lays them out -->
    <template v-else-if="shape === 'section'">
      <div v-if="toolbar" class="af-sk-section-bar">
        <span v-for="i in TOOLBAR_BUTTONS" :key="i" class="af-sk af-sk-tool"></span>
      </div>
      <div class="af-sk-section-grid" :style="{ gridTemplateColumns: sectionColumns }">
        <div class="af-sk-editor af-sk-lines af-sk-section-editor">
          <div v-for="i in count" :key="i" class="af-sk-code">
            <div class="af-sk-gutter"><div class="af-sk af-sk-number"></div></div>
            <div
              class="af-sk af-sk-mono"
              :style="{ marginLeft: indent(i), width: `calc(${share(i * 5)} * 0.55)` }"
            ></div>
          </div>
        </div>
        <div></div>
        <div v-if="!explorerFolded" class="af-sk-section-tree">
          <div class="af-sk-tree-head"><div class="af-sk af-sk-mono" style="width: 7rem"></div></div>
          <div v-for="i in TREE_ROWS" :key="i" class="af-sk-tree-row" :style="{ paddingLeft: treeIndent(i) }">
            <div class="af-sk af-sk-tree-icon"></div>
            <div class="af-sk af-sk-mono" :style="{ width: `calc(${share(i * 3)} * 0.6)` }"></div>
          </div>
        </div>
      </div>
    </template>
    <!-- buttons : on the title line, each one of its controls (the box itself takes no room) -->
    <template v-else-if="shape === 'buttons'">
      <span
        v-for="(w, i) in buttonWidths"
        :key="i"
        class="af-sk af-sk-button"
        :class="{ 'af-sk-search': w === 'search' }"
        :style="w === 'search' ? null : { width: w }"
      ></span>
    </template>
    <!-- tabs : the page's own tab bar, a grey word in each, the first one open -->
    <ul v-else-if="shape === 'tabs'" class="nav nav-tabs mb-0">
      <li v-for="i in count" :key="i" class="nav-item">
        <span class="nav-link af-sk-tab" :class="{ active: i === 1 }">
          <span class="af-sk af-sk-inline" :style="{ width: tabWidth(i) }"></span>
        </span>
      </li>
    </ul>
    <!-- the sign-in card's form (pages/login.vue) : its two fields, Sign in, its single sign-on -->
    <div v-else-if="shape === 'login'">
      <div class="af-sk af-sk-login-field"></div>
      <div class="af-sk af-sk-login-field"></div>
      <div class="af-sk af-sk-login-button"></div>
      <template v-if="count > 0">
        <div class="af-sk-divider">
          <span>{{ t('common.orDivider') }}</span>
        </div>
        <div class="af-sk-sso">
          <div v-for="i in count" :key="i" class="af-sk af-sk-sso-button"></div>
        </div>
      </template>
    </div>
    <!-- the single sign-on part of the sign-in card : the divider, then the providers' buttons -->
    <div v-else-if="shape === 'sso'">
      <div class="af-sk-divider">
        <span>{{ t('common.orDivider') }}</span>
      </div>
      <div class="af-sk-sso">
        <div v-for="i in count" :key="i" class="af-sk af-sk-sso-button"></div>
      </div>
    </div>
    <!-- text -->
    <div v-else>
      <div v-for="i in count" :key="i" class="af-sk af-sk-line" :style="{ width: share(i) }"></div>
    </div>
  </component>
</template>

<style scoped>
/* ------------------------------------------------------------------ */
/* a bar : the theme's secondary background, a lighter band sweeping  */
/* across it                                                          */
/* ------------------------------------------------------------------ */
.af-sk {
  border-radius: 0.375rem;
  background: linear-gradient(90deg, var(--bs-secondary-bg) 0%, var(--bs-tertiary-bg) 40%, var(--bs-secondary-bg) 80%);
  background-size: 300% 100%;
  animation: af-sk-shimmer 1.4s ease-in-out infinite;
}
@keyframes af-sk-shimmer {
  0% {
    background-position: 100% 0;
  }
  100% {
    background-position: 0 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .af-sk {
    animation: none;
  }
}
/* the delay : the space taken, nothing seen */
.af-sk-waiting {
  visibility: hidden;
}
/* ------------------------------------------------------------------ */
/* the tiles and text                                                 */
/* ------------------------------------------------------------------ */
.af-sk-icon {
  width: 3rem;
  height: 3rem;
  flex-shrink: 0;
}
.af-sk-title {
  height: 1rem;
  margin-bottom: 0.9rem;
}
.af-sk-line {
  height: 0.75rem;
  margin-bottom: 0.6rem;
}
/* ------------------------------------------------------------------ */
/* a list's frame, as the tables' (af-list-frame)                     */
/* ------------------------------------------------------------------ */
.af-sk-table {
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
  overflow: hidden;
}
.af-sk-row {
  display: flex;
  gap: 2rem;
  align-items: center;
  padding: 0.85rem 1rem;
  border-top: 1px solid var(--bs-border-color);
}
.af-sk-head {
  border-top: 0;
  background: var(--bs-tertiary-bg);
}
.af-sk-cell {
  height: 0.75rem;
}
/* ------------------------------------------------------------------ */
/* a field : the label's line (24px and its 8px margin), the field    */
/* (38px) and the 16px under it, as BsInput's                         */
/* ------------------------------------------------------------------ */
.af-sk-field {
  margin-bottom: 1rem;
}
.af-sk-field:last-child {
  margin-bottom: 0;
}
.af-sk-label {
  height: 0.8rem;
  margin: 0.35rem 0 0.85rem;
}
.af-sk-input {
  height: 2.375rem;
  max-width: var(--af-sk-field-max, 40rem);
}
/* ------------------------------------------------------------------ */
/* label and value rows                                               */
/* ------------------------------------------------------------------ */
.af-sk-pair {
  display: flex;
  align-items: center;
  min-height: 3.5rem;
  border-top: 1px solid var(--bs-border-color);
}
.af-sk-pair:first-child {
  border-top: 0;
}
.af-sk-pair-label {
  flex: 0 0 12rem;
}
.af-sk-pair-label .af-sk {
  max-width: calc(100% - 1.5rem);
}
.af-sk-pair-value {
  flex: 0 1 auto;
}
/* ------------------------------------------------------------------ */
/* a job's facts : the grid of its summary (pages/jobs.vue)           */
/* ------------------------------------------------------------------ */
.af-sk-facts-wrap {
  margin-bottom: 1.25rem;
}
.af-sk-heading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 1rem;
  min-height: 2.25rem;
}
.af-sk-heading-title {
  width: 16rem;
  height: 1.4rem;
  margin-right: 0.25rem;
}
.af-sk-pill {
  width: 4rem;
  height: 1.2rem;
  border-radius: 1rem;
}
.af-sk-facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border: 1px solid var(--bs-border-color);
  border-radius: 0.5rem;
  overflow: hidden;
}
.af-sk-fact {
  padding: 0.95rem 1.125rem 1.1rem;
  box-shadow:
    -1px 0 0 var(--bs-border-color),
    0 -1px 0 var(--bs-border-color);
}
.af-sk-fact-label {
  height: 0.6rem;
  margin-bottom: 0.85rem;
}
/* ------------------------------------------------------------------ */
/* an output's panel and code lines                                   */
/* ------------------------------------------------------------------ */
.af-sk-panel {
  border: 1px solid var(--bs-border-color);
  border-radius: 0.5rem;
  overflow: hidden;
}
/* a job's output's bars : the toolbar and a section's head, 46px each as the page's (measured),
   their buttons framed as the page's (af-frame-btn), 33px high */
.af-sk-out-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 46px;
  padding: 0 0.5rem 0 1rem;
  border-bottom: 1px solid var(--bs-border-color);
  background: var(--bs-tertiary-bg);
}
.af-sk-out-section {
  border-top: 1px solid var(--bs-border-color);
}
.af-sk-out-btn {
  flex: 0 0 auto;
  width: 155px;
  height: 33px;
  border-radius: 0.5rem;
}
.af-sk-out-btn-sm {
  width: 151px;
}
.af-sk-out-first {
  padding: 0.5rem 0;
}
.af-sk-toolbar {
  display: flex;
  align-items: center;
  gap: 1.25rem;
  height: 2.75rem;
  padding: 0 1rem;
  border-bottom: 1px solid var(--bs-border-color);
  background: var(--bs-tertiary-bg);
}
.af-sk-code {
  display: flex;
  align-items: center;
  height: 1.3rem;
}
.af-sk-gutter {
  flex: 0 0 4rem;
  align-self: stretch;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-right: 1rem;
  margin-right: 0.75rem;
  border-right: 1px solid var(--bs-border-color);
}
.af-sk-lines {
  padding: 0.5rem 0;
}
.af-sk-number {
  width: 1rem;
  height: 0.6rem;
}
.af-sk-mono {
  height: 0.65rem;
  border-radius: 0.2rem;
}
/* a workflow's graph : as its panel (AppAwxWorkflow) - its toolbar as tall as every header of a
   job's page, the graph's room under it, the start and the nodes at the graph's sizes
   (lib/workflowLayout.js : 70 by 32, 170 by 52, 60 apart) */
.af-sk-graph {
  margin-bottom: 1.25rem;
  border-color: var(--af-field-border);
}
.af-sk-graph-toolbar {
  height: 2.875rem;
  border-bottom-color: var(--af-field-border);
}
.af-sk-graph-area {
  display: flex;
  align-items: center;
  gap: 60px;
  padding: 0 31px;
  overflow: hidden;
}
.af-sk-graph-start {
  flex: 0 0 70px;
  height: 32px;
  border-radius: 16px;
}
.af-sk-graph-node {
  flex: 0 0 170px;
  height: 52px;
  border-radius: 0.5rem;
}
/* the designer's editor : the card's height, the lines cut at its bottom */
.af-sk-editor {
  flex: 1 1 auto;
  min-height: 12rem;
  overflow: hidden;
}
.af-skeleton-editor {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}
/* ------------------------------------------------------------------ */
/* the sign-in card : its floating fields (58px and the 16px under),  */
/* Sign in (42px), the divider and the providers' buttons, as         */
/* pages/login.vue lays them out                                      */
/* ------------------------------------------------------------------ */
.af-sk-login-field {
  height: 58px;
  margin-bottom: 1rem;
}
.af-sk-login-button {
  height: 42px;
}
/* the divider's "or" is the card's own word (it is not data) */
.af-sk-divider {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  color: var(--bs-secondary-color);
  font-size: 0.875rem;
  margin: 1.25rem 0 1rem;
  &::before,
  &::after {
    content: '';
    flex: 1;
    border-top: 1px solid var(--af-field-border);
  }
}
.af-sk-sso {
  display: flex;
  justify-content: center;
  gap: 0.75rem;
}
.af-sk-sso-button {
  width: 4.5rem;
  height: 3rem;
}
/* ------------------------------------------------------------------ */
/* a menu's count : the size of its pill (AppMenuBadge) with one or   */
/* two digits                                                         */
/* ------------------------------------------------------------------ */
.af-skeleton-badge {
  display: inline-flex;
  flex-shrink: 0;
}
.af-sk-badge {
  display: inline-block;
  width: 2.25rem;
  height: 18px;
  border-radius: 50rem;
  /* on the menu's own grey (tertiary) : the border's grey, to be seen there */
  background-image: linear-gradient(
    90deg,
    var(--bs-border-color) 0%,
    var(--bs-secondary-bg) 40%,
    var(--bs-border-color) 80%
  );
}
/* ------------------------------------------------------------------ */
/* a page's buttons : the controls of the title line (.af-title-      */
/* controls), its box taking no room, each bar a button's height      */
/* ------------------------------------------------------------------ */
.af-skeleton-buttons {
  display: contents;
}
/* ------------------------------------------------------------------ */
/* a designer section : the card's height, its toolbar, its grid      */
/* ------------------------------------------------------------------ */
.af-skeleton-section {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  /* never taller than the card it fills : its lines past the bottom are cut, so the card shows no
     scrollbar while it waits (the start-up screen's card is no flex column : the height too) */
  max-height: 100%;
  overflow: hidden;
}
/* the card around it does not scroll either while it holds only the placeholders (global : the
   card is the page's, outside this component) */
:global(.card-body:has(> .af-skeleton-section)),
:global(.card-body:has(> div > .af-skeleton-section)) {
  overflow: hidden;
}
/* the toolbar's row : icon buttons, the 9px under them the designer leaves (pages/designer.vue) */
.af-sk-section-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  padding-bottom: 9px;
}
.af-sk-tool {
  display: inline-block;
  /* a toolbar's icon button : 46px wide (its icon, its padding, its border), a button's height */
  width: 46px;
  height: calc(1.5rem + 0.75rem + 2px);
}
.af-sk-section-grid {
  display: grid;
  flex: 1 1 auto;
  min-height: 0;
  grid-template-rows: minmax(0, 1fr);
}
/* the editor and the explorer start where the section's do : under the editor's empty label */
.af-sk-section-editor,
.af-sk-section-tree {
  margin-top: 0.5rem;
  min-width: 0;
}
/* the editor's place : a grey area with the editor's frame, its lines in it, so the space the
   YAML will fill reads as a text area, not as lines on the card */
.af-sk-section-editor {
  padding: 0.5rem 0;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
  background: var(--bs-tertiary-bg);
}
/* the explorer's panel (styles/fileExplorer.scss .file-tree-panel) : its heading, its rows, on the
   same grey as the editor's place, so both read as the areas they will be */
.af-sk-section-tree {
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
  background: var(--bs-tertiary-bg);
  overflow: hidden;
}
.af-sk-tree-head {
  display: flex;
  align-items: center;
  height: calc(1.5rem + 1rem + 1px);
  padding: 0 0.75rem;
  border-bottom: 1px solid var(--bs-border-color);
}
.af-sk-tree-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  height: 2rem;
  padding-right: 0.75rem;
}
.af-sk-tree-icon {
  width: 0.9rem;
  height: 0.9rem;
  flex-shrink: 0;
  border-radius: 0.2rem;
}
/* one column (the designer's breakpoint) : the editor alone */
@media (max-width: 991.98px) {
  .af-sk-section-grid {
    grid-template-columns: 1fr !important;
  }
  .af-sk-section-tree {
    display: none;
  }
}
.af-sk-button {
  display: inline-block;
  /* a button's height (Bootstrap's : its line, its padding, its border), whatever the font around */
  height: calc(1.5rem + 0.75rem + 2px);
  min-width: 6rem;
}
/* a search box on the title line (a table's, the designer's) : as .af-table-search
   (styles/tables.scss), drawn as the box it will be - the field's frame and its icon's part on
   the left grey, the rest of it empty - not a grey bar */
.af-sk-search {
  flex: 1 1 8rem;
  max-width: 20rem;
  min-width: 8rem;
  position: relative;
  border: 1px solid var(--af-field-border, var(--bs-border-color));
  background: var(--bs-body-bg);
  animation: none;
  overflow: hidden;
}
.af-sk-search::before {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 2.5rem;
  border-right: 1px solid var(--af-field-border, var(--bs-border-color));
  background: linear-gradient(90deg, var(--bs-secondary-bg) 0%, var(--bs-tertiary-bg) 40%, var(--bs-secondary-bg) 80%);
  background-size: 300% 100%;
  animation: af-sk-shimmer 1.4s ease-in-out infinite;
}
/* ------------------------------------------------------------------ */
/* a tab and a word of a title                                        */
/* ------------------------------------------------------------------ */
.af-sk-tab {
  cursor: default;
}
.af-sk-inline {
  display: inline-block;
  height: 0.7em;
  vertical-align: middle;
}
</style>
