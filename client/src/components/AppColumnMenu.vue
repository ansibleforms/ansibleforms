<script setup>
/******************************************************************/
/*                                                                */
/*  The menu of a table's column, under its header : its order    */
/*  both ways, then its filter - its values as checkboxes with a  */
/*  search over them, a number from and to, or a first and a      */
/*  last day - and Clear filter. The rows follow each change.     */
/*  Closed by a click elsewhere, Escape, or the header again.     */
/*                                                                */
/*  @props:                                                       */
/*      anchor: HTMLElement - the header it hangs from            */
/*      kind: String - values, number, date, choice or none       */
/*            (choice : one of its values, picked alone ; none :  */
/*            its order only)                                     */
/*      label: String - the column's name                         */
/*      unit: String - the unit of a number (min, MB, %)          */
/*      dir: Number - the order it has : 1, -1, or 0              */
/*      filter: Object - its filter (lib/columnFilter.js)         */
/*      values: Array - the values offered, { value, label,       */
/*            pill } ; pill : its colour when the table shows it  */
/*            as one (lib/tableCells.js PILL), so does the menu   */
/*      chosen: String - the value a choice has, '' for all       */
/*                                                                */
/*  @emits:                                                       */
/*      sort - 1 or -1 ; filter - the new filter ;                */
/*      choose - the value picked, '' for all ; close             */
/*                                                                */
/******************************************************************/
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { dayCalendar, isFiltered, noFilter } from '@/lib/columnFilter';

const props = defineProps({
  anchor: { type: Object, required: true },
  kind: { type: String, default: 'none' },
  label: { type: String, default: '' },
  unit: { type: String, default: '' },
  dir: { type: Number, default: 0 },
  filter: { type: Object, default: () => noFilter() },
  values: { type: Array, default: () => [] },
  chosen: { type: String, default: '' },
});
const emit = defineEmits(['sort', 'filter', 'choose', 'close']);
const { t } = useI18n();

// the most checkboxes drawn : past it, the search finds the others
const MOST = 200;

// ─── its order ────────────────────────────────────────────────────────────────
const orders = computed(() => {
  const words = { number: 'Number', date: 'Date' }[props.kind] || 'Text';
  return [
    { dir: 1, icon: 'arrow-up', label: t(`dataTable.sort${words}Up`) },
    { dir: -1, icon: 'arrow-down', label: t(`dataTable.sort${words}Down`) },
  ];
});

// ─── its filter ───────────────────────────────────────────────────────────────
const change = (part) => emit('filter', { ...props.filter, ...part });
const bounds = computed(() =>
  ['from', 'to'].map((key) => ({
    key,
    label: t(`dataTable.${key}`) + (props.unit ? ` (${props.unit})` : ''),
  })),
);

// its days' calendar : today is the one of the clock the rows show their times on
const calendar = dayCalendar();

// the search over the values : a choice's stays in the menu, the others' filters the rows too
const typed = ref('');
const search = computed({
  get: () => (props.kind === 'choice' ? typed.value : props.filter.text),
  set: (text) => (props.kind === 'choice' ? (typed.value = text || '') : change({ text: text || '' })),
});
const found = computed(() => {
  const q = search.value.trim().toLowerCase();
  return q ? props.values.filter((o) => o.label.toLowerCase().includes(q)) : props.values;
});
const ticked = (value) => !props.filter.hidden.has(value);
const allTicked = computed(() => found.value.every((o) => ticked(o.value)));
const someTicked = computed(() => found.value.some((o) => ticked(o.value)));

/**
 * Ticks or unticks values.
 *
 * Args:
 *   list (object[]): the values, { value }.
 *   on (boolean): whether they are ticked.
 */
function tick(list, on) {
  const hidden = new Set(props.filter.hidden);
  for (const { value } of list) {
    if (on) hidden.delete(value);
    else hidden.add(value);
  }
  change({ hidden });
}

const clearable = computed(() => (props.kind === 'choice' ? !!props.chosen : isFiltered(props.filter)));

/**
 * Takes the column's filter off, and closes the menu.
 */
function clear() {
  if (props.kind === 'choice') emit('choose', '');
  else emit('filter', noFilter(props.kind));
  emit('close');
}

// ─── its place : under the header, whole on the screen ─────────────────────────
const box = ref(null);
const place = ref({ visibility: 'hidden' });
const GAP = 4;
const EDGE = 8;

/**
 * Puts the menu under its header, or above it when only there it has room, and follows it as the
 * page scrolls ; closed when the header is gone.
 */
function put() {
  if (!props.anchor.isConnected) return emit('close');
  if (!box.value) return;
  const head = props.anchor.getBoundingClientRect();
  const { offsetWidth: width, scrollHeight: height } = box.value;
  const below = window.innerHeight - head.bottom - GAP - EDGE;
  const above = head.top - GAP - EDGE;
  const up = below < Math.min(height, 260) && above > below;
  const left = Math.max(EDGE, Math.min(head.left, document.documentElement.clientWidth - width - EDGE));
  place.value = {
    left: `${left}px`,
    maxHeight: `${up ? above : below}px`,
    ...(up ? { bottom: `${window.innerHeight - head.top + GAP}px` } : { top: `${head.bottom + GAP}px` }),
  };
}

/**
 * Closes the menu on a press outside it : not on its header (which toggles it), nor on the
 * calendar of its dates, drawn on the page's body.
 *
 * Args:
 *   event (PointerEvent): the press.
 */
function pressed(event) {
  const { target } = event;
  if (box.value?.contains(target) || props.anchor.contains(target) || target.closest?.('.dp--menu-wrapper, .dp__menu'))
    return;
  emit('close');
}

/**
 * Escape : closes the menu alone, not what is under it (a day picked, a dialog), and gives the
 * focus back to the header.
 *
 * Args:
 *   event (KeyboardEvent): the key.
 */
function escaped(event) {
  if (event.key !== 'Escape') return;
  event.stopPropagation();
  props.anchor.focus?.();
  emit('close');
}

// the page's scroll moves the header ; the menu's own list does not
const scrolled = (event) => !box.value?.contains(event.target) && put();
onMounted(async () => {
  await nextTick();
  put();
  document.addEventListener('pointerdown', pressed, true);
  window.addEventListener('keydown', escaped, true);
  window.addEventListener('scroll', scrolled, true);
  window.addEventListener('resize', put);
  // by keyboard, the menu is the next stop
  if (props.anchor.matches?.(':focus-visible')) box.value?.querySelector('button')?.focus();
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', pressed, true);
  window.removeEventListener('keydown', escaped, true);
  window.removeEventListener('scroll', scrolled, true);
  window.removeEventListener('resize', put);
});
</script>
<template>
  <Teleport to="body">
    <div
      ref="box"
      class="dropdown-menu show af-col-menu"
      role="dialog"
      :aria-label="t('dataTable.columnMenu', { column: label })"
      :style="place"
    >
      <button
        v-for="o in orders"
        :key="o.dir"
        type="button"
        class="dropdown-item"
        :class="{ 'fw-bold': dir === o.dir }"
        :aria-pressed="dir === o.dir"
        @click="emit('sort', o.dir)"
      >
        <FaIcon :icon="o.icon" class="me-2" :fixedwidth="true" />{{ o.label }}
      </button>
      <template v-if="kind !== 'none'">
        <hr class="dropdown-divider" />
        <!-- a number, or the days : from and to -->
        <div v-if="kind === 'number'" class="d-flex gap-2 px-2">
          <input
            v-for="b in bounds"
            :key="b.key"
            type="number"
            step="any"
            class="form-control form-control-sm"
            :placeholder="b.label"
            :aria-label="b.label"
            :value="filter[b.key]"
            @input="change({ [b.key]: $event.target.value })"
          />
        </div>
        <div v-else-if="kind === 'date'" class="d-flex flex-column gap-2 px-2">
          <BsDateTime
            v-for="b in bounds"
            :key="b.key"
            dateType="date"
            teleport
            v-bind="calendar"
            :placeholder="b.label"
            :aria-label="b.label"
            :model-value="filter[b.key] || null"
            @update:model-value="change({ [b.key]: $event || '' })"
          />
        </div>
        <template v-else>
          <div class="px-2">
            <input
              v-model="search"
              type="search"
              class="form-control form-control-sm"
              :placeholder="t('common.search')"
              :aria-label="t('common.search')"
            />
          </div>
          <div class="af-col-values">
            <label v-if="kind === 'values' && found.length" class="af-col-value">
              <input
                type="checkbox"
                class="form-check-input"
                :checked="allTicked"
                :indeterminate="someTicked && !allTicked"
                @change="tick(found, $event.target.checked)"
              />
              <span>{{ t('dataTable.allValues') }}</span>
            </label>
            <label v-for="o in found.slice(0, MOST)" :key="o.value" class="af-col-value" :title="o.label">
              <input
                v-if="kind === 'values'"
                type="checkbox"
                class="form-check-input"
                :checked="ticked(o.value)"
                @change="tick([o], $event.target.checked)"
              />
              <input
                v-else
                type="radio"
                class="form-check-input"
                :checked="chosen === o.value"
                @change="emit('choose', o.value)"
              />
              <span v-if="o.pill" class="badge rounded-pill fw-semibold af-pill" :class="o.pill"
                ><span class="af-pill-label">{{ o.label }}</span></span
              >
              <span v-else>{{ o.label }}</span>
            </label>
            <div v-if="!found.length" class="af-col-note">{{ t('dataTable.noMatches') }}</div>
            <div v-else-if="found.length > MOST" class="af-col-note">
              {{ t('dataTable.moreValues', { n: found.length - MOST }) }}
            </div>
          </div>
        </template>
        <hr class="dropdown-divider" />
        <button type="button" class="dropdown-item" :disabled="!clearable" @click="clear">
          <FaIcon icon="filter-circle-xmark" class="me-2" :fixedwidth="true" />{{ t('dataTable.clearFilter') }}
        </button>
      </template>
    </div>
  </Teleport>
</template>
