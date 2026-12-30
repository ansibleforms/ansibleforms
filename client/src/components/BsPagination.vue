<script setup>
/****************************************************/
/*                                                  */
/*  Bootstrap Pagination Component                  */
/*                                                  */
/*  @props:                                         */
/*      dataList: Array - List of items to paginate  */
/*      total: Number - how many items there are, in */
/*        the place of dataList when the server      */
/*        pages them : the owner reads the page that */
/*        change tells                               */
/*      perPage: Number - Initial items per page      */
/*        (default 10). Without a size the user      */
/*        picked (a cookie), the largest size offered  */
/*        that fits the screen wins over it            */
/*        (lib/tableFit.js)                            */
/*      buttonsShown: Number - Number of buttons     */
/*      index: Number - Index of the item to show    */
/*      currentPage: Number - the page shown, from   */
/*        outside (a page's address)                 */
/*                                                  */
/*  @emit:                                          */
/*      change: Array - List of items to show (none  */
/*        with total), then { page, pageSize, pages } */
/*                                                  */
/****************************************************/

import { watch, ref, computed, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { measureFit, fitSize, nearestSize, PAGE_SIZES, rememberFittedSize } from '@/lib/tableFit';
import { pageBoxes } from '@/lib/pageBoxes';
import Helpers from '@/lib/Helpers';
import { useI18n } from 'vue-i18n';

// INIT

const { t } = useI18n();
const emit = defineEmits(['change']);

// PROPS

const props = defineProps({
  dataList: { type: Array, default: () => [] },
  total: { type: Number, default: null },
  perPage: { type: Number, default: 10 },
  buttonsShown: { type: Number },
  index: { type: Number },
  name: { type: String, default: null },
  // the page shown, when its owner keeps it (a record page's tab : in the address)
  currentPage: { type: Number, default: null },
});

// DATA

const page = ref(0);
// the prop only seeds the initial page size : a perPage the user picked
// before is restored from the cookie on mount and wins over it
const pageSize = ref(props.perPage);
// the sizes offered (lib/tableFit.js) : the screen picks among them too, never a size of its own
const SIZES = PAGE_SIZES;
// the page size follows the screen until the user picks one (or picked one before)
const fitting = ref(true);
const navEl = ref(null);

// METHODS

function setPage(p) {
  page.value = p;
  change();
}
function paginate(list) {
  let from = page.value * pageSize.value - pageSize.value;
  let to = page.value * pageSize.value;
  return list.slice(from, to);
}
function change() {
  // Do not emit a slice taken with an out-of-range page.
  //
  // displayedItems recomputes as soon as pageSize changes, while `page` is still
  // the old, now too-large number - and the watcher that clamps `page` is a
  // separate one that runs afterwards. So raising rows-per-page on the last page
  // emitted an EMPTY slice first (page 10 at 100/page = rows 900-1000 of 250) and
  // only then the corrected one. On the audit page each emit starts its own
  // request, so two were in flight at once and whichever answered last won: the
  // table could settle on rows 0-24 while the pager highlighted page 3.
  //
  // Skipping here is safe because the clamp watcher calls setPage(), which emits
  // again with a valid page. Checked explicitly rather than relying on the two
  // watchers' registration order.
  if (pageCount.value && page.value > pageCount.value) return;
  // Second argument: what the pager currently IS. A listener cannot work the page
  // size out from the slice alone - a short slice means either "the last page" or
  // "the user picked a smaller size", and audit.vue guessed wrong, so choosing a
  // SMALLER rows-per-page did nothing at all. Existing listeners that take only the
  // slice are unaffected.
  emit('change', displayedItems.value, { page: page.value, pageSize: pageSize.value, pages: pageCount.value });
}

// COMPUTED

// how many items there are, and the pages they take : an empty list still has one (empty) page, so
// the pager shows an active "1"
const count = computed(() => props.total ?? props.dataList.length);
const pageCount = computed(() => Math.max(1, Math.ceil(count.value / pageSize.value)));

const displayedItems = computed(() => (props.total === null ? paginate(props.dataList) : []));

const displayedPages = computed(() => pageBoxes(page.value, pageCount.value, props.buttonsShown));

const showFirstPage = computed(() => {
  return pageCount.value > 0 && !displayedPages.value.includes(1);
});

const showLastPage = computed(() => {
  return pageCount.value > 1 && !displayedPages.value.includes(pageCount.value);
});

const showFirstEllipsis = computed(() => {
  return page.value > 2 && pageCount.value >= 2 && !displayedPages.value.includes(2);
});

const showLastEllipsis = computed(() => {
  return !displayedPages.value.includes(pageCount.value - 1) && page.value < pageCount.value - 1;
});

const pageByIndex = computed(() => {
  if (!(props.index > 0)) return 1;
  let x = props.index / pageSize.value;
  let target = Math.floor(x + 1);
  // clamp defensively: a stale/inconsistent index must never resolve to a
  // page outside the valid range (which would render an empty slice)
  return Math.min(Math.max(target, 1), pageCount.value);
});

// WATCHERS

watch(displayedItems, () => {
  change();
});
// paged by the server : another size is another page to read
watch(pageSize, () => {
  if (props.total !== null) change();
});

// keep `page` inside the valid range whenever the page count shrinks:
// raising perPage, deleting the last rows of the last page or a filter that
// narrows the list would otherwise leave `page` beyond the last one and
// paginate() would slice past the end, rendering an empty table
watch(pageCount, (last) => {
  if (page.value > last) {
    setPage(last);
  } else if (page.value < 1) {
    setPage(1);
  }
});

// the size the user picks : kept (a cookie, when the pager has a name), and the screen no longer
// sets it
function pickSize() {
  fitting.value = false;
  if (props.name) {
    try {
      Helpers.setCookie(`pagination_${props.name}_perPage`, String(pageSize.value), 365);
    } catch (e) {}
  }
}

// the rows that fit the screen, measured once the table shows rows : the pager's block (the range
// and the boxes) and the table above it. Rows not there yet (a list still loading) : tried again
// a little later, a few times
let fitTimer = null;
function fitToScreen(tries = 10) {
  clearTimeout(fitTimer);
  if (!fitting.value) return;
  nextTick(() => {
    if (!fitting.value || !navEl.value) return;
    const count = measureFit(navEl.value.closest('.af-table-pager') || navEl.value);
    if (count) {
      // the largest size offered that fits, else the smallest
      const size = fitSize(count, SIZES);
      // kept for the pager's next start (a list read page by page asks for it at once)
      rememberFittedSize(props.name, size);
      if (size !== pageSize.value) pageSize.value = size;
    } else if (tries > 0) {
      fitTimer = setTimeout(() => fitToScreen(tries - 1), 300);
    }
  });
}
// the window resized : fitted again, a moment after the last change
let resizeTimer = null;
function onResize() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => fitToScreen(0), 200);
}

// EVENTS

onMounted(() => {
  // restore perPage from cookie when a name is provided
  if (props.name) {
    const saved = Helpers.getCookie(`pagination_${props.name}_perPage`);
    if (saved && !isNaN(parseInt(saved))) {
      // a size no longer offered (25, before 20 replaced it) : the nearest one
      pageSize.value = nearestSize(parseInt(saved), SIZES);
      fitting.value = false;
    }
  }
  setPage(props.currentPage > 0 ? Math.min(props.currentPage, pageCount.value) : pageByIndex.value);
  fitToScreen();
  window.addEventListener('resize', onResize);
});

onBeforeUnmount(() => {
  clearTimeout(fitTimer);
  clearTimeout(resizeTimer);
  window.removeEventListener('resize', onResize);
});

// the list arriving (it was empty while loading) : its rows to measure now
watch(
  () => count.value > 0,
  (has) => {
    if (has) fitToScreen();
  },
);

// the page set from outside (Back to an address with another page)
watch(
  () => props.currentPage,
  (p) => {
    if (p > 0 && p !== page.value) setPage(Math.min(p, pageCount.value));
  },
);
</script>
<template>
  <!-- the page size, then the page boxes : the size outside the list, so Previous is its first
       box and gets the rounded left corners, as Next the right ones -->
  <nav ref="navEl" :aria-label="t('common.pagination')" class="af-pager-nav">
    <select class="form-select af-page-size" v-model="pageSize" :aria-label="t('common.pageSize')" @change="pickSize">
      <option v-for="size in SIZES" :key="size" :value="size">{{ size }}</option>
    </select>
    <ul class="pagination justify-content-end user-select-none">
      <!-- Previous and Next disabled at either end : no button there, no pointer -->
      <li :role="page <= 1 ? null : 'button'" class="page-item" :class="{ disabled: page <= 1 }">
        <a class="page-link" @click="setPage(page - 1)"
          ><FaIcon icon="angles-left" class="af-pager-arrow me-1" />{{ t('common.previous') }}</a
        >
      </li>
      <li role="button" class="page-item" :class="{ active: 1 == page }">
        <a class="page-link" v-if="showFirstPage" @click="setPage(1)" :aria-label="t('common.goToPage', { n: 1 })">1</a>
      </li>
      <li class="page-item" v-if="showFirstEllipsis">
        <span class="page-link">&hellip;</span>
      </li>
      <li
        role="button"
        class="page-item"
        :class="{ active: pageNumber == page }"
        v-for="pageNumber in displayedPages"
        :key="pageNumber"
      >
        <a class="page-link" @click="setPage(pageNumber)" :aria-label="t('common.goToPage', { n: pageNumber })">{{
          pageNumber
        }}</a>
      </li>
      <li class="page-item" v-if="showLastEllipsis">
        <span class="page-link">&hellip;</span>
      </li>
      <li role="button" class="page-item" :class="{ active: page == pageCount }">
        <a
          class="page-link"
          v-if="showLastPage"
          @click="setPage(pageCount)"
          :aria-label="t('common.goToPage', { n: pageCount })"
          >{{ pageCount }}</a
        >
      </li>
      <li :role="page >= pageCount ? null : 'button'" class="page-item" :class="{ disabled: page >= pageCount }">
        <a class="page-link" @click="setPage(page + 1)"
          >{{ t('common.next') }}<FaIcon icon="angles-right" class="af-pager-arrow ms-1"
        /></a>
      </li>
    </ul>
  </nav>
</template>

<style scoped>
/* Bootstrap's .pagination is a <ul>, so it inherits the list reset's 1rem bottom
   margin. Stacked on the card body's own 1rem padding that made every paginated card
   sit 32px clear of its bottom edge, while a card without a pager sits at 16px. Zero
   it here so ALL tables match - the alternative is every consumer remembering a
   compensating class. */
.pagination {
  margin-bottom: 0;
}
/* the nav's own layout (.af-pager-nav, .af-page-size, .af-pager-arrow) : styles/tables.scss, shared
   with the pager's grey placeholder (AppSkeleton) */
</style>
