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
/*             'tiles'  the forms page's grid of tiles (202px)    */
/*             'table'  a list : its header and rows              */
/*             'lines'  text                                      */
/*             'form'   fields : a label over each field (a form, */
/*                      a record's tab, a settings page)          */
/*             'detail' label and value rows (a profile, checks)  */
/*             'gauges' a dashboard's cards (Compute) : each a   */
/*                      title, a number, a bar, then a chart     */
/*                      (charts) and facts (facts)               */
/*             'gauge'  one such card, alone (the Summary's)      */
/*             'figures' a row of cards, each a label, a number   */
/*                      and a small line (Insights, Storage)      */
/*             'days'   a chart by day in its card (the same)     */
/*             'usage'  a page with a history (AppUsageHistory) : */
/*                      figures, count cards, a chart, a table    */
/*             'today'  the Jobs of today : their numbers, the    */
/*                      open table, as many rows as the last time */
/*             'summary' the Summary : its lines that need        */
/*                      attention, today's numbers, its chart,    */
/*                      its cards and its failed jobs             */
/*             'topology' the Topology's graph : the controller,  */
/*                      then the runners and builders, as many    */
/*                      cards as the last time                    */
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
/*      charts: Boolean - for 'gauges' : a chart in every card    */
/*      bars: Boolean - for 'gauges' : a bar under every number   */
/*              (none on the Network's : a count is no share)     */
/*      facts: Boolean - for 'gauges' : facts in every card, under */
/*              its chart (Compute, Network)                      */
/*      columns: String - for 'section' : its editor's, its line's */
/*              and its explorer's widths (config/fileExplorer.js */
/*              explorerColumns) ; none : as a section opens      */
/*      widths: Array - the buttons' widths in pixels, for        */
/*              'buttons' (as their labels make them), 'search'   */
/*              for a table's search box, or a button itself,     */
/*              { icon, label, caret } : as wide as its label     */
/*              makes it ; none : count buttons                   */
/*              of usual widths. For 'tabs' : each tab's word's   */
/*              width in pixels ; none : usual widths             */
/*                                                                */
/*      tabs: Array - for 'tabs' : the page's tabs, { icon, label } */
/*              (config/settingsTabs.js) : each grey tab as wide  */
/*              as its icon and label make it ; none : count tabs */
/*              of the widths given (widths) or of usual ones     */
/*      fields: Array - for 'form' : the fields by their labels,  */
/*              { label, required (its star), kind ('box',        */
/*              'switch', 'editor', 'value', 'preview', 'note' :  */
/*              a line of text), height (its box's), help (its    */
/*              lines), span (its room, to the next label) } ;    */
/*              for                                               */
/*              'detail' : a card's rows,                         */
/*              { label, value (its width) }, under the card's    */
/*              heading (the account's name)                      */
/*      activeTab: Number - for 'tabs' : the open one (0)         */
/*      pager: Object - for 'pager' : the pager under a list as   */
/*              it was left (lib/pageShape.js readPager) : its    */
/*              count, its page size, its boxes                   */
/*      form: Object - for 'formPage' : a form's body as it was   */
/*              left (lib/pageShape.js readForm) : its toolbar,   */
/*              its groups of fields, its Submit bar, in place    */
/*      empty: Boolean - for 'table' with tableColumns : the list */
/*              had no rows : its empty line (BsDataTable's)      */
/*      headless: Boolean - for 'table' with tableColumns : no    */
/*              header row (the status checks')                   */
/*      rowHeights: Array - for 'table' with tableColumns : each  */
/*              row's height in px, when not the usual 37         */
/*      tallRows: Array - for 'table' with tableColumns : the     */
/*              rows (from 1) of two lines (a permission's note)  */
/*      help: Boolean - for 'form' : each field as a settings     */
/*              page's, its box with its icon's part, its value,  */
/*              its help line (two now and then) under it         */
/*      list: String - for 'insight' : its table's list           */
/*              (lib/listSkeleton.js)                             */
/*      tableColumns: Array - for 'table' : the list's own columns */
/*              (lib/jobsTableSkeleton.js JOBS_COLUMNS), each     */
/*              { width, head, cell, align, kind } : its width in */
/*              px, its label's and its value's widths in px,     */
/*              'end' for a number, and 'check', 'icon', 'pill',  */
/*              'menu', 'empty' or 'spacer' (what the others      */
/*              leave) for a tick box, an icon, a status (cell :  */
/*              its width), the row's menu, nothing ;             */
/*              none : three cells a row                          */
/*                                                                */
/*  The fields of 'form' are at most 40rem wide, as the settings  */
/*  pages' ; --af-sk-field-max on a parent changes it (a form's   */
/*  fields take the whole card : none).                           */
/*                                                                */
/******************************************************************/

import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { useI18n } from 'vue-i18n';
import { EXPLORER_WIDTH, explorerColumns, explorerFolded } from '@/config/fileExplorer';
import { pageShape } from '@/lib/pageShape';
import { firstTodayTab, tabsOfDay } from '@/config/settingsTabs';
import { resolveButton } from '@/lib/titleButtons';
import { fitListColumns, listColumns, listIsEmpty, listSkeletonRows, listTotal } from '@/lib/listSkeleton';
import { openingView } from '@/lib/topologyGraph';

// INIT

const { t, te, locale } = useI18n();

// PROPS

const props = defineProps({
  shape: { type: String, default: 'lines' },
  count: { type: Number, default: 6 },
  delay: { type: Number, default: 150 },
  width: { type: String, default: '8em' },
  height: { type: Number, default: 194 },
  widths: { type: Array, default: null },
  toolbar: { type: Boolean, default: false },
  charts: { type: Boolean, default: false },
  bars: { type: Boolean, default: true },
  facts: { type: Boolean, default: false },
  columns: { type: String, default: '' },
  tableColumns: { type: Array, default: null },
  list: { type: String, default: null },
  help: { type: Boolean, default: false },
  tabs: { type: Array, default: null },
  activeTab: { type: Number, default: 0 },
  tallRows: { type: Array, default: null },
  headless: { type: Boolean, default: false },
  empty: { type: Boolean, default: false },
  rowHeights: { type: Array, default: null },
  fields: { type: Array, default: null },
  form: { type: Object, default: null },
  pager: { type: Object, default: null },
});

// today's jobs as the last time : their cards, on the Summary too ; their tabs with their counts (the
// schedules' not theirs to see : no tab), the open one's table with the rows that fit ; an empty one
// says so
const todayLook = computed(() => {
  if (!['today', 'summary'].includes(props.shape)) return null;
  const known = listTotal('today/running') !== null;
  // (another day picked : its counts not known)
  const isToday = props.shape === 'summary' || !new URLSearchParams(window.location.search).get('day');
  const tabs = tabsOfDay(isToday)
    .map((tab) => ({ ...tab, label: t(tab.label), count: isToday ? listTotal(`today/${tab.key}`) : null }))
    .filter((tab) => tab.key !== 'scheduled' || tab.count !== null || !known)
    .map((tab) => ({ ...tab, count: tab.count ?? undefined }));
  const word = window.location.pathname.split('/observability/jobs/')[1] || firstTodayTab(tabs);
  const open = Math.max(
    0,
    tabs.findIndex((tab) => tab.key === word),
  );
  // the first time : those a window this tall holds under the tabs (measured : 546px, rows of 37px)
  const fit = listTotal('today/fit') ?? Math.max(1, Math.floor((window.innerHeight - 546) / 37));
  const empty = tabs[open].count === 0;
  // its columns as wide as it was left with (with rows, or empty as now), else as usual ; an empty
  // table's are as wide as their labels
  // (the page's plain address opens the first tab with something, which may have been another one)
  const usual = listColumns(`today/${tabs[open].key}`);
  const kept = pageShape(window.location.pathname)?.table?.columns;
  const left = kept?.length === usual.length ? kept : null;
  const asHead = (c) => (c.head ? { ...c, width: Math.max(101, c.head + 55) } : c);
  return {
    tabs,
    open,
    columns: left && left.some((c) => c.cell) !== empty ? left : empty ? usual.map(asHead) : usual,
    rows: Math.min(fit, tabs[open].count ?? fit),
  };
});

// the Summary's own as the last time : its notice's lines, its failed jobs (none : a line says so)
const summaryLook = computed(() => ({
  attention: listTotal('summary/attention') || 0,
  failures: listTotal('summary/failures') ?? 5,
}));

// the topology's cards, for each column a number for each group : as many as the last time ; the
// graph placed as the real one opens (lib/topologyGraph.js)
const topologyCards = computed(() => [
  [listSkeletonRows('topology/controllers')],
  [
    listIsEmpty('topology/builders') ? 0 : listSkeletonRows('topology/builders'),
    listSkeletonRows('topology/runners'),
  ].filter(Boolean),
]);
const topologyStage = ref(null);
const topologyGraph = ref(null);
onMounted(() => {
  const graph = topologyGraph.value;
  if (!graph) return;
  const { x, y, k } = openingView(
    { width: graph.offsetWidth, height: graph.offsetHeight },
    topologyStage.value.clientWidth,
    topologyStage.value.clientHeight,
  );
  graph.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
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
  // a list's table : its width read now (before it is painted) and as it changes
  if (grid.value) {
    gridWidth.value = grid.value.clientWidth;
    if (typeof ResizeObserver !== 'undefined') {
      gridObserver = new ResizeObserver(() => {
        if (grid.value) gridWidth.value = grid.value.clientWidth;
      });
      gridObserver.observe(grid.value);
    }
  }
});
onBeforeUnmount(() => {
  gridObserver?.disconnect();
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
// an Insights page's figures : the runs' have one more (their wait for a runner)
const insightFigures = computed(() => (props.list === 'statistics' ? 5 : 4));
// a title line's buttons : Save last, Delete before it, the page's own actions first (Test
// connection, Change password) wider
const button = (i) => (i === props.count ? '5.5rem' : i === props.count - 1 ? '6.5rem' : '10.5rem');
// each a width in pixels, or 'search' : a table's search box (20rem, down to 10rem)
const buttonWidths = computed(() =>
  props.widths
    ? props.widths.map((w) => resolveButton(w, { t, te, locale: locale.value })).filter(Boolean)
    : Array.from({ length: props.count }, (_, i) => button(i + 1)),
);
// a list's own columns : each its width, the spacer what they leave
// the column a row's second line (a note) is drawn in : the widest with text
// a list's table : its width followed, its columns giving way in a narrow one as the real ones do
// (lib/listSkeleton.js fitListColumns)
const grid = ref(null);
const gridWidth = ref(0);
let gridObserver = null;
const columnsShown = computed(() => fitListColumns(props.tableColumns, gridWidth.value));
const widestColumn = computed(() =>
  (columnsShown.value || []).filter((c) => c.cell && !c.kind).reduce((a, c) => (!a || c.cell > a.cell ? c : a), null),
);
const gridColumns = computed(() =>
  (columnsShown.value || [])
    .map((c) => (c.kind === 'spacer' ? (c.squeezed ? '0px' : 'minmax(0, 1fr)') : `${c.width || 100}px`))
    .join(' '),
);
// a cell's value to its column's side (a number at the end), a tick box or a menu in its middle
const cellClass = (c) => ({
  'justify-content-end': c.align === 'end',
  'justify-content-center': c.kind === 'menu',
  'af-sk-grid-spacer': c.kind === 'spacer',
});
// a text's width : its usual one, a little longer or shorter from row to row, as real values are
const VARY = [1, 0.8, 0.95, 0.7, 1, 0.85, 0.9, 0.75];
const cellWidth = (c, i) => `${Math.round((c.cell || 60) * VARY[(i + (c.width || 0)) % VARY.length])}px`;
// a field's help line : a sentence, 25 to 45rem
const HELPS = ['34rem', '27rem', '42rem', '30rem', '45rem', '25rem', '38rem'];
const helpWidth = (i) => HELPS[i % HELPS.length];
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
    <!-- the forms page : its grid of tiles, an icon square, the form's name on two lines and three
         lines of its description in each, as tall as a usual tile -->
    <div v-else-if="shape === 'tiles'" class="row align-content-stretch g-4">
      <div v-for="i in count" :key="i" class="col-md-6 col-lg-4 col-xxl-3">
        <div class="card h-100 p-4">
          <div class="d-flex gap-3">
            <div class="af-sk af-sk-icon"></div>
            <div class="flex-grow-1 af-sk-tile-text">
              <div class="af-sk af-sk-title"></div>
              <div class="af-sk af-sk-title" :style="{ width: share(i) }"></div>
              <div class="af-sk af-sk-line"></div>
              <div class="af-sk af-sk-line" style="width: 92%"></div>
              <div class="af-sk af-sk-line" :style="{ width: share(i + 3) }"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <!-- a list whose columns are known (tableColumns) : its table's own columns, each as wide as usual,
         its labels in the header, then rows as tall as its rows, each cell drawn as its value is (a
         tick box, a text to its side, a status pill, the row's menu) -->
    <div
      v-else-if="shape === 'table' && tableColumns"
      ref="grid"
      class="af-sk-table af-sk-grid"
      :style="{ gridTemplateColumns: gridColumns }"
    >
      <div v-if="!headless" class="af-sk-grid-row af-sk-grid-head">
        <div v-for="(c, j) in columnsShown" :key="j" class="af-sk-grid-cell" :class="cellClass(c)">
          <span v-if="c.kind === 'check'" class="af-sk af-sk-check"></span>
          <span v-else-if="c.head" class="af-sk af-sk-cell" :style="{ width: `${c.head}px` }"></span>
        </div>
      </div>
      <!-- no rows : the table's line saying so, across it, its words in the middle -->
      <div v-if="empty" class="af-sk-grid-row">
        <div class="af-sk-grid-cell af-sk-grid-empty"><span class="af-sk af-sk-cell" style="width: 4rem"></span></div>
      </div>
      <div v-for="i in empty ? 0 : count" :key="i" class="af-sk-grid-row">
        <div
          v-for="(c, j) in columnsShown"
          :key="j"
          class="af-sk-grid-cell"
          :class="[
            cellClass(c),
            { 'af-sk-grid-tall': tallRows?.includes(i), 'af-sk-grid-two': tallRows?.includes(i) && c === widestColumn },
          ]"
          :style="rowHeights?.[i - 1] ? { height: `${rowHeights[i - 1]}px` } : null"
        >
          <span v-if="c.kind === 'check'" class="af-sk af-sk-check"></span>
          <span
            v-else-if="c.kind === 'pill'"
            class="af-sk af-sk-status"
            :style="c.cell ? { width: cellWidth(c, i) } : null"
          ></span>
          <span v-else-if="c.kind === 'icon'" class="af-sk af-sk-cell-icon"></span>
          <span v-else-if="c.kind === 'menu'" class="af-sk af-sk-dots"></span>
          <span v-else-if="c.cell" class="af-sk af-sk-cell" :style="{ width: cellWidth(c, i) }"></span>
          <!-- a second line (a note) under the widest column's text -->
          <span
            v-if="tallRows?.includes(i) && c === widestColumn"
            class="af-sk af-sk-cell af-sk-grid-note"
            :style="{ width: cellWidth(c, i + 3) }"
          ></span>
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
    <!-- fields with their help (help) : the label, the field's box with its icon's part on the left
         and its value, the help line under it (two, now and then), as BsInput lays them out -->
    <!-- fields by their labels : each label as wide as its word (unseen in a grey bar), then its
         box, its switch or a preview's lines, and its help lines, as BsInput lays them out -->
    <!-- the pager under a list as it was left : its boxes framed as the real ones, their words and
         the count grey, as wide as they were (styles/tables.scss, .af-table-pager) -->
    <div v-else-if="shape === 'pager' && pager" class="af-table-pager" aria-hidden="true">
      <span class="af-table-count af-sk-word">{{ pager.count }}<span class="af-sk af-sk-word-bar"></span></span>
      <span class="af-pager-nav">
        <span class="form-select af-page-size"
          ><span class="af-sk-word">{{ pager.size }}<span class="af-sk af-sk-word-bar"></span></span
        ></span>
        <ul class="pagination justify-content-end mb-0">
          <li v-for="(b, i) in pager.boxes" :key="i" class="page-item">
            <span class="page-link"
              ><span class="af-sk-word"
                ><FaIcon v-if="b.before" :icon="b.before" class="af-pager-arrow me-1" />{{ b.label
                }}<FaIcon v-if="b.after" :icon="b.after" class="af-pager-arrow ms-1" /><span
                  class="af-sk af-sk-word-bar"
                ></span></span
            ></span>
          </li>
        </ul>
      </span>
    </div>
    <!-- a form's body as it was left : its toolbar's switches, each group a card with its fields
         where they were (a label, its box or its choices), the Submit bar -->
    <div
      v-else-if="shape === 'formPage' && form"
      class="af-sk-form-page"
      :style="{ height: `${(form.offset || 0) + form.height}px` }"
    >
      <!-- each part placed from the body's top, under the title line (offset : a margin would join
           the title line's) -->
      <div class="af-sk-form-toolbar" :style="{ top: `${form.offset || 0}px` }">
        <span v-for="(w, i) in form.toolbar" :key="i" class="af-sk-switch-line" :style="{ width: `${w}px` }">
          <span class="af-sk af-sk-switch"></span>
          <span class="af-sk af-sk-cell ms-2" :style="{ width: `${Math.max(0, w - 40)}px` }"></span>
        </span>
      </div>
      <div
        v-for="(g, i) in form.groups"
        :key="i"
        class="card af-sk-form-group"
        :style="{ top: `${(form.offset || 0) + g.top}px`, height: `${g.height}px` }"
      >
        <template v-for="(f, j) in g.fields" :key="j">
          <span
            class="af-sk af-sk-form-label"
            :style="{ top: `${f.top + 4}px`, left: `${f.left}%`, width: `${f.label}px` }"
          ></span>
          <span
            v-if="f.box?.framed"
            class="af-sk-form-box"
            :style="{
              top: `${f.box.top}px`,
              left: `${f.box.left}%`,
              width: `${f.box.width}%`,
              height: `${f.box.height}px`,
            }"
          ></span>
          <span
            v-else-if="f.box"
            class="af-sk af-sk-form-value"
            :style="{
              top: `${f.box.top + Math.max(0, (f.box.height - 16) / 2)}px`,
              left: `${f.box.left}%`,
              width: `${f.box.width}%`,
            }"
          ></span>
        </template>
      </div>
      <div
        v-if="form.submit"
        class="af-sk af-sk-form-submit"
        :style="{ top: `${(form.offset || 0) + form.submit.top}px`, height: `${form.submit.height}px` }"
      ></div>
    </div>
    <div v-else-if="shape === 'form' && fields">
      <div
        v-for="(f, i) in fields"
        :key="i"
        class="af-sk-field af-sk-field-help"
        :class="{ 'af-sk-field-plain': !f.help && f.kind !== 'preview' }"
        :style="f.span ? { height: `${f.span}px`, marginBottom: 0, marginTop: f.lead ? `${f.lead}px` : null } : null"
      >
        <!-- a note, a line of text (a password changed elsewhere) -->
        <div v-if="f.kind === 'note'" class="af-sk-label-line">
          <span class="af-sk af-sk-cell" style="width: 24rem"></span>
        </div>
        <div v-else class="af-sk-label-line">
          <span class="af-sk-word fw-bold" aria-hidden="true"
            >{{ f.label }}<span v-if="f.required" class="ms-1">*</span><span class="af-sk af-sk-word-bar"></span
          ></span>
        </div>
        <template v-if="f.kind === 'note'"></template>
        <div v-else-if="f.kind === 'switch'" class="af-sk-switch-line"><span class="af-sk af-sk-switch"></span></div>
        <!-- a radio group : a line per choice, its round button and its words -->
        <template v-else-if="f.kind === 'radio'">
          <div v-for="o in f.options || 2" :key="o" class="af-sk-radio-line">
            <span class="af-sk af-sk-radio"></span>
            <span class="af-sk af-sk-cell" :style="{ width: `${5 + ((i + o) % 3) * 2}rem` }"></span>
          </div>
        </template>
        <!-- an editor (a code or text box) : a frame as tall as it was, a few grey lines in it -->
        <div v-else-if="f.kind === 'editor'" class="af-sk-editor-box" :style="{ height: `${f.height || 120}px` }">
          <div v-for="l in 3" :key="l" class="af-sk af-sk-cell" :style="{ width: helpWidth(i + l) }"></div>
        </div>
        <!-- a value in a frame of its own (the SSH key's art, its public key) : the frame as tall as
             it was, each line of its text grey, as long as it was -->
        <div
          v-else-if="f.kind === 'framed' && f.frame"
          class="af-sk-framed"
          :style="{ height: `${f.height}px`, padding: `${f.frame.pad[0]}px ${f.frame.pad[1]}px` }"
        >
          <div
            v-for="(w, l) in f.frame.widths"
            :key="l"
            class="af-sk-framed-line"
            :style="{ height: `${f.frame.line}px` }"
          >
            <span class="af-sk af-sk-cell" :class="{ 'af-sk-mono': f.frame.mono }" :style="{ width: `${w}px` }"></span>
          </div>
        </div>
        <!-- a value (a fact shown, not edited) : a line of text -->
        <div v-else-if="f.kind === 'value'" class="af-sk-switch-line">
          <span class="af-sk af-sk-cell" style="width: 10rem"></span>
        </div>
        <div v-else-if="f.kind === 'preview'" class="af-sk-preview">
          <div class="af-sk af-sk-cell" style="width: 16rem"></div>
          <div class="af-sk af-sk-cell" style="width: 12rem"></div>
        </div>
        <div v-else class="af-sk-box" :style="f.height ? { height: `${f.height}px` } : null">
          <span class="af-sk af-sk-box-value" :style="{ width: `calc(${share(i + 2)} * 0.7)` }"></span>
        </div>
        <div v-for="h in f.help || 0" :key="h" class="af-sk-help-line">
          <div class="af-sk af-sk-help" :style="{ width: helpWidth(i + h) }"></div>
        </div>
      </div>
    </div>
    <div v-else-if="shape === 'form' && help">
      <div v-for="i in count" :key="i" class="af-sk-field af-sk-field-help">
        <div class="af-sk-label-line"><div class="af-sk af-sk-label" :style="{ width: label(i) }"></div></div>
        <div class="af-sk-box">
          <span class="af-sk af-sk-box-value" :style="{ width: `calc(${share(i + 2)} * 0.7)` }"></span>
        </div>
        <div class="af-sk-help-line"><div class="af-sk af-sk-help" :style="{ width: helpWidth(i) }"></div></div>
        <div v-if="i % 2 === 0" class="af-sk-help-line">
          <div class="af-sk af-sk-help" :style="{ width: helpWidth(i + 3) }"></div>
        </div>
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
    <!-- a card of rows by their labels (the account) : its heading band, then each row's label
         (unseen in a grey bar) in its column and its value -->
    <div v-else-if="shape === 'detail' && fields" class="card">
      <div class="af-sk-identity"><span class="af-sk af-sk-cell" style="width: 6rem"></span></div>
      <ul class="list-group list-group-flush">
        <li v-for="(f, i) in fields" :key="i" class="list-group-item af-sk-detail">
          <span class="af-sk-detail-label"
            ><span class="af-sk-word" aria-hidden="true">{{ f.label }}<span class="af-sk af-sk-word-bar"></span></span
            >&#32;<span v-if="f.count" class="af-sk af-sk-count"></span
          ></span>
          <span class="af-sk-detail-value"
            ><span class="af-sk af-sk-cell" :style="{ width: f.value || '6rem' }"></span
          ></span>
        </li>
      </ul>
    </div>
    <div v-else-if="shape === 'detail'">
      <div v-for="i in count" :key="i" class="af-sk-pair">
        <div class="af-sk-pair-label">
          <div class="af-sk af-sk-cell" :style="{ width: label(i) }"></div>
        </div>
        <div class="af-sk af-sk-cell af-sk-pair-value" :style="{ width: `calc(${share(i + 1)} * 0.6)` }"></div>
      </div>
    </div>
    <!-- a dashboard's cards, as AppGaugeCard draws them : the same rows at
         the same heights, so nothing moves when they come -->
    <div v-else-if="['gauges', 'gauge'].includes(shape)" :class="{ 'af-gauge-cards': shape === 'gauges' }">
      <div v-for="i in count" :key="i" class="card">
        <div class="card-body">
          <div class="af-sk af-sk-cell af-sk-gauge-title"></div>
          <div class="af-sk af-sk-gauge-value"></div>
          <div v-if="bars" class="af-sk af-sk-gauge-bar"></div>
          <div class="af-sk af-sk-cell af-sk-gauge-detail"></div>
          <div v-if="charts" class="af-sk af-sk-gauge-chart"></div>
          <template v-if="facts">
            <div v-for="n in 3" :key="n" class="af-sk-gauge-fact">
              <div class="af-sk af-sk-cell" style="width: 5rem"></div>
              <div class="af-sk af-sk-cell" :style="{ width: share(n + 1) }"></div>
            </div>
          </template>
        </div>
      </div>
    </div>
    <!-- a row of figures (AppInsightFigure), a card each -->
    <div v-else-if="shape === 'figures'" class="af-insight-figures" :style="{ '--af-figures': count }">
      <div v-for="i in count" :key="i" class="card">
        <div class="card-body">
          <div class="af-sk-summary-label"><div class="af-sk af-sk-cell" style="width: 60%"></div></div>
          <div class="af-insight-figure"><div class="af-sk" style="width: 4rem; height: 1.75rem"></div></div>
          <div class="af-insight-versus d-flex align-items-center">
            <div class="af-sk af-sk-cell" style="width: 80%"></div>
          </div>
        </div>
      </div>
    </div>
    <!-- a chart by day (AppDayChart) in its card -->
    <div v-else-if="shape === 'days'" class="card">
      <div class="card-body">
        <!-- its title, its legend (one part has none), its bars : AppDayChart's heights -->
        <div class="af-sk" style="width: 9rem; height: 1.2rem; margin-bottom: 0.5rem"></div>
        <div
          v-if="list !== 'host-changes'"
          class="af-sk"
          style="width: 14rem; height: 1.21875rem; margin-bottom: 1rem"
        ></div>
        <div class="af-sk" style="height: 12.375rem"></div>
      </div>
    </div>
    <!-- an Insights page (AppInsight) : its figures, its chart and its table ; a Resources page's
         (AppUsageHistory), its last minutes too -->
    <div v-else-if="['insight', 'usage'].includes(shape)" class="af-insight">
      <AppSkeleton shape="figures" :count="insightFigures" :delay="0" />
      <AppSkeleton
        v-if="shape === 'usage'"
        shape="gauges"
        :count="count"
        :bars="list !== 'network'"
        charts
        facts
        :delay="0"
      />
      <AppSkeleton shape="days" :list="list" :delay="0" />
      <div class="card">
        <div class="card-body">
          <AppSkeleton
            shape="table"
            :delay="0"
            :count="Math.min(10, listSkeletonRows(list))"
            :tableColumns="listColumns(list)"
            :empty="listIsEmpty(list)"
          />
        </div>
      </div>
    </div>
    <!-- the Jobs of today (pages/admin/today-jobs.vue) and the Summary (pages/admin/summary.vue) : their
         cards, at the same heights -->
    <div v-else-if="['today', 'summary'].includes(shape)" :class="`af-${shape}`">
      <div v-if="shape === 'summary' && summaryLook.attention" class="af-notice">
        <div class="af-sk-summary-label"><div class="af-sk af-sk-cell" style="width: 9rem"></div></div>
        <ul class="af-notice-list list-unstyled">
          <li v-for="i in summaryLook.attention" :key="i" class="af-sk-summary-label">
            <div class="af-sk af-sk-cell" :style="{ width: `calc(${share(i)} * 0.4)` }"></div>
          </li>
        </ul>
      </div>
      <div class="af-today-tiles">
        <div v-for="tab in todayLook.tabs" :key="tab.key" class="card af-today-tile">
          <div class="card-body">
            <div class="af-sk-summary-label"><div class="af-sk af-sk-cell" style="width: 60%"></div></div>
            <div class="af-today-number">
              <div class="af-sk" :style="{ width: '3rem', height: shape === 'today' ? '2rem' : '1.5rem' }"></div>
            </div>
          </div>
        </div>
      </div>
      <div v-if="shape === 'today'" class="af-today-tables">
        <AppSkeleton shape="tabs" :tabs="todayLook.tabs" :activeTab="todayLook.open" :delay="delay" />
        <div class="card tab-card-flush-card" :class="{ 'af-today-rows': todayLook.rows }">
          <div class="card-body">
            <AppSkeleton
              shape="table"
              :count="todayLook.rows"
              :tableColumns="todayLook.columns"
              :empty="!todayLook.rows"
              :delay="delay"
            />
          </div>
        </div>
      </div>
      <template v-else>
        <div class="card">
          <div class="card-body">
            <!-- its title, its legend and its bars (AppDayChart's heights), its three figures -->
            <div class="af-sk" style="width: 9rem; height: 1.2rem; margin-bottom: 0.5rem"></div>
            <div class="af-summary-week">
              <div>
                <div class="af-sk" style="width: 14rem; height: 1.21875rem; margin-bottom: 1rem"></div>
                <div class="af-sk" style="height: 12.375rem"></div>
              </div>
              <div class="af-summary-figures">
                <div v-for="i in 3" :key="i">
                  <div class="af-sk-summary-label"><div class="af-sk af-sk-cell" style="width: 60%"></div></div>
                  <div class="af-insight-figure">
                    <div class="af-sk" style="width: 4rem; height: 1.75rem"></div>
                  </div>
                  <div class="af-insight-versus d-flex align-items-center">
                    <div class="af-sk af-sk-cell" style="width: 80%"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="af-gauge-cards af-summary-system">
          <AppSkeleton v-for="i in 4" :key="i" shape="gauge" :count="1" :delay="0" />
        </div>
        <div class="card">
          <div class="card-body">
            <div class="af-sk" style="width: 9rem; height: 1.2rem; margin-bottom: 1.8rem"></div>
            <AppSkeleton
              shape="table"
              :count="summaryLook.failures"
              :tableColumns="listColumns('summary/failures')"
              :empty="!summaryLook.failures"
              :delay="0"
            />
          </div>
        </div>
      </template>
    </div>
    <!-- the topology's graph (AppTopology), at the same size and place -->
    <div v-else-if="shape === 'topology'" class="af-sk-panel af-sk-graph af-topology-panel mb-0">
      <div class="af-sk-toolbar af-sk-graph-toolbar">
        <div class="af-sk af-sk-cell" style="width: 13rem"></div>
        <div class="af-sk af-sk-cell ms-auto" style="width: 9rem"></div>
        <div class="af-sk af-sk-cell" style="width: 14rem"></div>
      </div>
      <div ref="topologyStage" class="af-topology-viewport">
        <div ref="topologyGraph" class="af-topology">
          <div v-for="(groups, c) in topologyCards" :key="c" class="af-topology-column">
            <template v-for="(cards, g) in groups" :key="g">
              <div class="af-sk-topology-title" :class="{ 'af-topology-next': g }">
                <div class="af-sk af-sk-cell" style="width: 7rem"></div>
              </div>
              <div :class="c === 0 && cards > 1 ? 'af-topology-group' : 'af-topology-cards'">
                <div v-for="i in cards" :key="i" class="af-topology-node af-sk-topology-node">
                  <div class="af-sk af-sk-cell" style="width: 60%"></div>
                  <div class="af-sk af-sk-cell" style="width: 45%"></div>
                  <div class="af-sk af-sk-cell" style="width: 75%"></div>
                </div>
              </div>
            </template>
          </div>
        </div>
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
         and its five buttons (Apply filter, Show extravars, Show artifacts, Copy,
         Download : 155 by 33, 8px apart), the run's first line, then the playbook's section head,
         46px, its name, count and status, its two buttons (Copy, Download : 151 by 33), then its
         lines -->
    <div v-else-if="shape === 'output'" class="af-sk-panel af-sk-output">
      <div class="af-sk-out-bar">
        <div class="af-sk af-sk-cell" style="width: 9rem"></div>
        <span v-for="i in 5" :key="i" class="af-sk af-sk-out-btn" :class="{ 'ms-auto': i === 1 }"></span>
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
    <!-- a log (the server log) : its lines as the page draws them, each its number at the right of
         the grey column, its text after it (pages/logs.vue) -->
    <div v-else-if="shape === 'log'" class="af-sk-log">
      <div v-for="i in count" :key="i" class="af-sk-log-line">
        <!-- its number : as wide as its digits (1 to 9, then 10 ...) -->
        <div class="af-line-no af-sk-log-no">
          <span class="af-sk af-sk-log-number" :style="{ width: `${String(i).length * 0.5}rem` }"></span>
        </div>
        <div class="af-sk af-sk-mono" :style="{ width: `calc(${share(i * 5)} * 0.55)` }"></div>
      </div>
    </div>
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
      <template v-for="(w, i) in buttonWidths" :key="i">
        <!-- a button known by its icon and label : drawn unseen in a grey box, as wide as the real
             one in any font and language (a menu's caret too) -->
        <!-- a switch with its label (the designer's) : the switch grey, its label a grey word, as
             wide as the real ones -->
        <!-- a select (a date's year, month, day) : its box as wide as its longest choice, every
             choice unseen in one place, a grey word for the one picked -->
        <span
          v-if="typeof w === 'object' && w.select"
          class="form-select af-sk-select"
          :class="{ 'af-period': w.period }"
          aria-hidden="true"
        >
          <span class="af-sk-select-words">
            <span v-for="(o, k) in w.select.options" :key="k" class="af-sk-select-option">{{ o }}</span>
            <span class="af-sk-word af-sk-select-option"
              >{{ w.select.value }}<span class="af-sk af-sk-word-bar"></span
            ></span>
          </span>
        </span>
        <span v-else-if="typeof w === 'object' && w.switch" class="af-sk-switch-word" aria-hidden="true">
          <span class="af-sk af-sk-switch"></span>
          <span class="af-sk-word"
            ><FaIcon :icon="w.icon" size="sm" class="me-1" />{{ w.label }}<span class="af-sk af-sk-word-bar"></span
          ></span>
        </span>
        <span
          v-else-if="typeof w === 'object'"
          class="af-sk af-sk-button af-sk-button-word"
          :class="{ 'af-sk-button-split': w.split }"
          aria-hidden="true"
        >
          <span :class="{ 'dropdown-toggle': w.caret }"><FaIcon :icon="w.icon" class="me-1" />{{ w.label }}</span>
        </span>
        <span
          v-else
          class="af-sk af-sk-button"
          :class="{ 'af-sk-search': w === 'search' }"
          :style="w === 'search' ? null : { width: w }"
        ></span>
      </template>
    </template>
    <!-- tabs : the page's own tab bar, a grey word in each, the first one open -->
    <!-- tabs known (tabs) : each its real icon and label, unseen, under a grey bar as wide as they
         are, so the grey tab is the real one's width in any font and language -->
    <ul v-else-if="shape === 'tabs' && tabs" class="nav nav-tabs mb-0">
      <li v-for="(tab, i) in tabs" :key="i" class="nav-item">
        <span class="nav-link af-sk-tab" :class="{ active: i === activeTab }">
          <span class="af-sk-tab-word" aria-hidden="true">
            <!-- the icon, a space, the label : as the pages' tabs (their line break is a space) -->
            <FaIcon :icon="tab.icon" class="me-1" />&#32;{{ tab.label }}
            <!-- a tab that counts its rows (a role's Users) : its count's room, a digit until read -->
            <span v-if="'count' in tab && tab.count !== null" class="badge af-tab-count ms-1">{{
              tab.count ?? 0
            }}</span>
            <span class="af-sk af-sk-tab-bar"></span>
          </span>
        </span>
      </li>
    </ul>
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
/* on a notice (the Summary's Needs attention) : its bars in the notice's own orange */
.af-notice .af-sk {
  background-image: linear-gradient(
    90deg,
    color-mix(in srgb, var(--af-notice-dark) 32%, transparent) 0%,
    color-mix(in srgb, var(--af-notice-dark) 16%, transparent) 40%,
    color-mix(in srgb, var(--af-notice-dark) 32%, transparent) 80%
  );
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
  .af-sk,
  .af-sk-search::before,
  .af-sk-search::after,
  .af-sk-box::before {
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
/* a tile's text set as the real tile's (pages/index.vue) : each bar in the middle of a 24px line,
   the name's two lines and the description's three each followed by a paragraph's 16px, so a grey
   tile is as tall as one with a long name and a few lines of description (202px with its border).
   The text is a column of flex items, so the margins add up instead of collapsing */
.af-sk-tile-text {
  display: flex;
  flex-direction: column;
}
.af-sk-tile-text .af-sk-title {
  margin: 0.25rem 0;
}
.af-sk-tile-text .af-sk-line {
  margin: 0.375rem 0;
}
/* the paragraph's 16px after the name, and after the description */
.af-sk-tile-text .af-sk-title + .af-sk-line {
  margin-top: 1.375rem;
}
.af-sk-tile-text .af-sk-line:last-child {
  margin-bottom: 1.375rem;
}
/* ------------------------------------------------------------------ */
/* a dashboard's cards (Resources) : its title's line, 24px, then 8 ; */
/* the number's, 48 ; the bar ; the detail's line ; the chart         */
/* ------------------------------------------------------------------ */
.af-sk-gauge-title {
  width: 7rem;
  margin: 0.25rem 0 0.75rem;
}
.af-sk-gauge-value {
  width: 6rem;
  height: 2rem;
  margin: 0.5rem 0;
}
.af-sk-gauge-bar {
  height: 0.625rem;
  margin-top: 1rem;
}
.af-sk-gauge-detail {
  width: 12rem;
  max-width: 100%;
  margin-top: 0.75rem;
}
.af-sk-gauge-value + .af-sk-gauge-detail {
  margin-top: 1.25rem;
}
/* (without a chart nor facts : the rest of its line) */
.af-sk-gauge-detail:last-child {
  margin-bottom: 1.25rem;
}
.af-sk-gauge-chart {
  height: 8.75rem;
  margin-top: 5rem;
}
.af-sk-gauge-fact {
  /* two lines, 24px each */
  display: flex;
  flex-direction: column;
  justify-content: space-around;
  height: 3rem;
  margin-top: 1rem;
}
/* (the first one's room over the list) */
:not(.af-sk-gauge-fact) + .af-sk-gauge-fact {
  margin-top: 1.5rem;
}
/* ------------------------------------------------------------------ */
/* the Summary : a number's label                                     */
/* ------------------------------------------------------------------ */
.af-sk-summary-label {
  display: flex;
  align-items: center;
  /* a line of text : a number's label is smaller in a smaller window */
  height: 1.5em;
}
/* ------------------------------------------------------------------ */
/* the topology : a column's title, a card's three lines              */
/* ------------------------------------------------------------------ */
.af-sk-topology-title {
  display: flex;
  align-items: center;
  height: 1.5rem;
}
.af-sk-topology-node {
  display: flex;
  flex-direction: column;
  justify-content: space-around;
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
/* in a card : no box of its own, its bars to the card's edges (the card's padding taken back), as
   the real table's frame (styles/tables.scss .af-table-frame) */
.card-body > .af-skeleton-table,
.card-body > div > .af-skeleton-table {
  margin: calc(-1 * var(--bs-card-spacer-y)) calc(-1 * var(--bs-card-spacer-x));
}
/* under tabs the card pads 1.25rem on top and zeroes its last child's bottom margin : taken back
   as the real frame does (styles/tables.scss) */
.tab-card-flush-card > .card-body > .af-skeleton-table,
.tab-card-flush-card > .card-body > div > .af-skeleton-table {
  margin-top: -1.25rem;
  margin-bottom: -1rem !important;
}
.card-body > .af-skeleton-table > .af-sk-table,
.card-body > div > .af-skeleton-table > .af-sk-table {
  border: 0;
  border-radius: var(--bs-card-inner-border-radius);
}
/* a list with its own columns : a grid, each row as tall as the real one (a header of 42px, rows
   of 37px, measured on the jobs list), each cell padded as the table's */
.af-sk-grid {
  display: grid;
}
.af-sk-grid-row {
  display: contents;
}
/* the empty line (BsDataTable's : its words in the middle, 1rem above and under them) */
.af-sk-grid-cell.af-sk-grid-empty {
  grid-column: 1 / -1;
  justify-content: center;
}
.af-sk-grid-head + .af-sk-grid-row > .af-sk-grid-cell.af-sk-grid-empty {
  height: 44px;
}
/* the first row shares its top line with the header, as in the real table (its borders collapse) */
.af-sk-grid-head + .af-sk-grid-row > .af-sk-grid-cell {
  height: 36px;
}
.af-sk-grid-head + .af-sk-grid-row > .af-sk-grid-cell.af-sk-grid-tall {
  height: 58px;
}
/* a row of two lines (a permission with its note) : its cells as tall, the note's under the text */
.af-sk-grid-cell.af-sk-grid-tall {
  height: 59px;
}
.af-sk-grid-cell.af-sk-grid-two {
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  gap: 0.6rem;
}
.af-sk-grid-note {
  height: 0.6rem;
}
.af-sk-grid-cell {
  display: flex;
  align-items: center;
  min-width: 0;
  height: 37px;
  padding: 0 0.9rem;
  border-top: 1px solid var(--bs-border-color-translucent);
  overflow: hidden;
}
.af-sk-grid-head > .af-sk-grid-cell {
  height: 42px;
  border-top: 0;
  background: var(--bs-tertiary-bg);
}
/* the spacer : only what the columns leave, no padding of its own (as the table's) */
.af-sk-grid-cell.af-sk-grid-spacer {
  padding: 0;
}
/* the first column a little further from the edge, as the table's (styles/tables.scss) */
.af-sk-grid-row > .af-sk-grid-cell:first-child {
  padding-left: 1.25rem;
}
.af-sk-grid-head .af-sk-cell {
  height: 0.6rem;
}
.af-sk-check {
  width: 1rem;
  height: 1rem;
  flex-shrink: 0;
  border-radius: 0.25em;
}
.af-sk-status {
  width: 4.75rem;
  height: 1.15rem;
  border-radius: 50rem;
}
/* a cell's icon (Enabled's check : 20 by 16px) */
.af-sk-cell-icon {
  width: 1.25rem;
  height: 1rem;
}
.af-sk-dots {
  width: 0.3rem;
  height: 1rem;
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
/* a field with its help, as a settings page lays it out (measured) : the label on a 24px line, 8px
   above the 38px box, its help lines of 21px from 4px under it, 24px to the next field */
.af-sk-field-help {
  margin-bottom: 1.5rem;
}
.af-sk-label-line {
  display: flex;
  align-items: center;
  height: 1.5rem;
  margin-bottom: 0.5rem;
}
.af-sk-label-line .af-sk-label {
  margin: 0;
}
/* the field's box : its frame, its icon's part on the left grey, a value grey in it (as the search
   box's placeholder, .af-sk-search) */
.af-sk-box {
  position: relative;
  display: flex;
  align-items: center;
  height: 2.375rem;
  max-width: var(--af-sk-field-max, 40rem);
  padding-left: calc(2.875rem + 0.75rem);
  border: 1px solid var(--af-field-border, var(--bs-border-color));
  border-radius: 0.375rem;
  background: var(--bs-body-bg);
  overflow: hidden;
}
.af-sk-box::before {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 2.875rem;
  border-right: 1px solid var(--af-field-border, var(--bs-border-color));
  background: linear-gradient(90deg, var(--bs-secondary-bg) 0%, var(--bs-tertiary-bg) 40%, var(--bs-secondary-bg) 80%);
  background-size: 300% 100%;
  animation: af-sk-shimmer 1.4s ease-in-out infinite;
}
.af-sk-box-value {
  height: 0.75rem;
  max-width: 100%;
}
.af-sk-help-line {
  display: flex;
  align-items: center;
  height: 1.3125rem;
  margin-top: 0.25rem;
}
.af-sk-help {
  height: 0.6rem;
  max-width: 100%;
}
/* a label known by its word : the word unseen, a grey bar as wide as it (any font, any language) */
.af-sk-word {
  position: relative;
  display: inline-block;
  color: transparent;
  white-space: nowrap;
}
.af-sk-word-bar {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 0.8rem;
  transform: translateY(-50%);
}
/* a field without help : 16px to the next (the password's) */
.af-sk-field-help.af-sk-field-plain {
  margin-bottom: 1rem;
}
.af-sk-field-help:last-child {
  margin-bottom: 0;
}
/* a switch's line (24px), its switch 2rem by 1rem */
/* a form's body as it was left : each part where it was */
.af-sk-form-page {
  position: relative;
}
.af-sk-form-toolbar {
  position: absolute;
  left: 0;
  display: flex;
  gap: 1rem;
  height: 1.5rem;
}
.af-sk-form-group,
.af-sk-form-submit {
  position: absolute;
  left: 0;
  right: 0;
}
.af-sk-form-label,
.af-sk-form-box,
.af-sk-form-value {
  position: absolute;
}
.af-sk-form-label,
.af-sk-form-value {
  height: 1rem;
}
.af-sk-form-box {
  border: 1px solid var(--af-field-border, var(--bs-border-color));
  border-radius: 0.375rem;
  background: var(--bs-body-bg);
}
.af-sk-switch-line {
  display: flex;
  align-items: center;
  height: 1.5rem;
}
.af-sk-switch {
  width: 2rem;
  height: 1rem;
  border-radius: 0.5rem;
}
/* a radio group's choice, as a form-check of the app (.af-short-check) : its button, its words */
.af-sk-radio-line {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  height: 1.5rem;
  margin-bottom: 0.6rem;
}
.af-sk-radio {
  width: 1rem;
  height: 1rem;
  border-radius: 50%;
}
/* a framed value : its frame, its lines at its text's height, each bar as tall as a word's letters */
.af-sk-framed {
  border: 1px solid var(--bs-border-color);
  border-radius: var(--bs-border-radius);
  overflow: hidden;
}
.af-sk-framed-line {
  display: flex;
  align-items: center;
}
.af-sk-framed-line > .af-sk {
  max-width: 100%;
}
/* an editor's frame (a code or text box), its lines grey */
.af-sk-editor-box {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.75rem;
  border: 1px solid var(--bs-border-color);
  border-radius: var(--bs-border-radius);
  overflow: hidden;
}
/* a preview's lines (the date and time) */
.af-sk-preview {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.9rem;
  height: 4.375rem;
}
/* the account's card : its heading band as a table's header, its rows as pages/profile.vue's */
.af-sk-identity {
  display: flex;
  align-items: center;
  height: 2.5rem;
  padding: 0 1.25rem;
  background-color: var(--bs-tertiary-bg);
  border-top-left-radius: inherit;
  border-top-right-radius: inherit;
}
.af-sk-identity + .list-group {
  border-top: 1px solid var(--bs-border-color);
}
.af-sk-detail {
  display: flex;
  align-items: center;
  gap: 1rem;
  min-height: 3.5rem;
  padding: 0 1.25rem;
}
.af-sk-detail-label {
  flex: 0 0 11rem;
  font-weight: 500;
}
/* a count beside a label (pages/profile.vue .af-count) */
.af-sk-count {
  display: inline-block;
  width: 1.4rem;
  height: 1.125rem;
  margin-left: 0.35rem;
  vertical-align: middle;
}
.af-sk-detail-value {
  flex: 1 1 auto;
  display: flex;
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
/* a log's lines (pages/logs.vue) : 24px each, the number's grey column 40px at the card's left
   edge, the text 16px after it ; straight in a card's body, its padding taken back as the log's
   (#scroller) */
.af-sk-log-line {
  display: flex;
  align-items: center;
  height: 1.5rem;
}
.af-sk-log-no {
  flex: 0 0 40px;
  align-self: stretch;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-right: 0.25rem;
  margin-right: 1rem;
}
:global(.card-body:has(.af-skeleton-log)) {
  position: relative;
}
/* the log's room : the whole card body, its padding included, to its bottom whatever the window's
   height (its lines cut there, as a long log's) */
:global(.af-skeleton.af-skeleton-log) {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
/* a line's number : a grey a step darker than its column's, so it shows on it */
.af-sk-log-number {
  height: 0.6rem;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--bs-secondary-color) 30%, var(--bs-secondary-bg)) 0%,
    color-mix(in srgb, var(--bs-secondary-color) 15%, var(--bs-secondary-bg)) 40%,
    color-mix(in srgb, var(--bs-secondary-color) 30%, var(--bs-secondary-bg)) 80%
  );
  background-size: 300% 100%;
}
/* a select's placeholder : its choices in one grid cell, so the box is as wide as the longest */
.af-sk-select {
  display: inline-flex;
  align-items: center;
  width: auto;
}
.af-sk-select-words {
  display: inline-grid;
}
.af-sk-select-option {
  grid-area: 1 / 1;
  white-space: nowrap;
  visibility: hidden;
}
.af-sk-select-option.af-sk-word {
  visibility: visible;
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
  padding: 0;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
  /* the editor as Ace draws it (measured) : its gutter of line numbers grey from top to bottom,
     51px wide, the code beside it on the page's colour */
  background: linear-gradient(90deg, var(--bs-secondary-bg) 51px, var(--bs-body-bg) 51px);
  overflow: hidden;
}
/* its lines as Ace's : 18px high, the number at the gutter's right less its 13px padding, the code
   4px after the gutter */
.af-sk-section-editor .af-sk-code {
  height: 18px;
}
.af-sk-section-editor .af-sk-gutter {
  flex: 0 0 51px;
  padding-right: 13px;
  margin-right: 4px;
  border-right: 0;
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
  /* a button's height (Bootstrap's : its line, its padding, its border), whatever the font around ;
     its width the one given (a Save is 89px), never a least one */
  height: calc(1.5rem + 0.75rem + 2px);
}
/* a search box on the title line (a table's, the designer's) : as .af-table-search
   (styles/tables.scss), drawn as the box it will be - the field's frame, its icon's part on the
   left grey and a grey word for its placeholder text - not a grey bar */
/* with a caret of its own beside it (a split button : the forms' view), the caret's button's room */
.af-sk-button-word.af-sk-button-split {
  padding-right: 2.5rem;
}
/* a switch and its label (the designer's), as a form-switch lays them out after its margin */
.af-sk-switch-word {
  display: inline-flex;
  align-items: center;
  gap: 0.75rem;
  margin-left: 1rem;
  height: 2.375rem;
  white-space: nowrap;
}
.af-sk-switch-word .af-sk-word-bar {
  height: 0.8rem;
}
/* a button known by its label : the real button's padding and border, its icon and label unseen,
   so the grey box is as wide as the button will be */
.af-sk-button-word {
  display: inline-flex;
  align-items: center;
  padding: 0 calc(0.75rem + 1px);
  color: transparent;
  white-space: nowrap;
  line-height: 1.5;
}
.af-sk-button-word svg {
  opacity: 0;
}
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
  /* as wide as the real box's icon part (measured : 46px) */
  width: 2.875rem;
  border-right: 1px solid var(--af-field-border, var(--bs-border-color));
  background: linear-gradient(90deg, var(--bs-secondary-bg) 0%, var(--bs-tertiary-bg) 40%, var(--bs-secondary-bg) 80%);
  background-size: 300% 100%;
  animation: af-sk-shimmer 1.4s ease-in-out infinite;
}
/* its placeholder text ("Search") : a grey word where it will be, after the input's padding
   (measured : 12px), as long and as tall as the word's small letters */
.af-sk-search::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 3.625rem;
  width: 3.5rem;
  height: 0.7rem;
  transform: translateY(-50%);
  border-radius: 0.375rem;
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
/* a known tab's word : its icon and label take their room unseen, the grey bar over them */
.af-sk-tab-word {
  position: relative;
  color: transparent;
}
.af-sk-tab-word > svg {
  opacity: 0;
}
.af-sk-tab-word > .badge {
  color: transparent;
  background: none;
}
.af-sk-tab-bar {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 0.7em;
  transform: translateY(-50%);
}
.af-sk-inline {
  display: inline-block;
  height: 0.7em;
  vertical-align: middle;
}
</style>
