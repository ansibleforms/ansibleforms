<script setup>
/******************************************************************/
/*                                                                */
/*  AppDayChart : what the Insights pages count, a bar a day,     */
/*  each of its parts a colour. The first part is at the bottom,  */
/*  so it compares from one day to the next (what failed). The    */
/*  pointer over a day, or the arrow keys, read it ; a screen     */
/*  reader has the same as a table.                               */
/*                                                                */
/*  @props:                                                       */
/*      days: Array - { at, a count for each part, total }, the   */
/*             oldest first (lib/insights.js countsByDay)         */
/*      parts: Array - { key, label, tone }, from the bottom of a */
/*             bar to its top ; tone, its colour : a pill's       */
/*             (lib/tableCells.js PILL), so as the badges ; says, */
/*             the day's number it stands for when that is not    */
/*             its height (the highest, over the average)         */
/*      label: String - what it shows                             */
/*      picked: Date - the day (or hour) picked, the others       */
/*             dimmed                                             */
/*      max: Number - the top of the chart (a disk's size) ; none */
/*             a round number over the highest day                */
/*      format: Function - a count as it is said (bytes) ; none : */
/*             a number                                           */
/*      hours: Boolean - the hours of a day rather than days      */
/*                                                                */
/*  @emits:                                                       */
/*      pick (Date) - a day (or an hour) clicked, with a bar or   */
/*             not, or Enter on it                                */
/*                                                                */
/******************************************************************/
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { chartTop } from '@/lib/insights';
import { PILL } from '@/lib/tableCells';

const props = defineProps({
  days: { type: Array, required: true },
  parts: { type: Array, required: true },
  label: { type: String, default: '' },
  picked: { type: Date, default: null },
  max: { type: Number, default: null },
  format: { type: Function, default: null },
  hours: { type: Boolean, default: false },
});
const emit = defineEmits(['pick']);
const { locale } = useI18n();

const number = (n) => (props.format ? props.format(n) : new Intl.NumberFormat(locale.value).format(n));
const top = computed(() => props.max || chartTop(Math.max(0, ...props.days.map((d) => d.total))));
const TIME = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const day = computed(
  () => new Intl.DateTimeFormat(locale.value, props.hours ? TIME : { day: 'numeric', month: 'short' }),
);
const fullDay = computed(
  () =>
    new Intl.DateTimeFormat(locale.value, {
      ...{ weekday: 'short', day: 'numeric', month: 'short' },
      ...(props.hours ? TIME : { year: 'numeric' }),
    }),
);
const countOf = (d, part) => number(d[part.says || part.key]);
// the days named under the chart : seven at most, evenly apart, the last one (today) among them ; of the
// hours, midnight
const named = computed(() => {
  const every = Math.ceil(props.days.length / 7);
  const last = props.days.length - 1;
  return props.days.map((d, i) => ({ ...d, i })).filter(({ i }) => (props.hours ? i : last - i) % every === 0);
});
const middleOf = (i) => ((i + 0.5) / props.days.length) * 100;

// ─── the day read ─────────────────────────────────────────────────────────────

const readAt = ref(null);
const read = computed(() => props.days[readAt.value] || null);
/**
 * Reads the day under the pointer : its whole column, not only its bar.
 *
 * Args:
 *   event (PointerEvent): the pointer's move over the chart.
 */
function readUnder(event) {
  const box = event.currentTarget.getBoundingClientRect();
  const at = Math.floor(((event.clientX - box.left) / box.width) * props.days.length);
  readAt.value = Math.min(props.days.length - 1, Math.max(0, at));
}
/**
 * Reads the day before or after the one read ; from none, the last with a bar (of today's hours, not
 * one still to come).
 *
 * Args:
 *   by (number): -1 or 1.
 */
function readNext(by) {
  const last = props.days.length - 1;
  const lastBar = props.days.findLastIndex((d) => d.total);
  readAt.value =
    readAt.value === null ? (lastBar < 0 ? last : lastBar) : Math.min(last, Math.max(0, readAt.value + by));
}
/**
 * Picks the day read : one with nothing too, which the page then says.
 *
 * Args:
 *   event (Event): the click or the key ; it goes no further, as one outside undoes the pick.
 */
function pickRead(event) {
  if (!read.value) return;
  event.stopPropagation();
  emit('pick', read.value.at);
}
const spoken = computed(() =>
  read.value
    ? `${fullDay.value.format(read.value.at)}: ${props.parts.map((p) => `${p.label} ${countOf(read.value, p)}`).join(', ')}`
    : props.label,
);
</script>

<template>
  <div>
    <!-- (a single part : the title says it) -->
    <div v-if="parts.length > 1" class="af-days-legend" aria-hidden="true">
      <span v-for="part in parts" :key="part.key"><i :class="PILL[part.tone]"></i>{{ part.label }}</span>
    </div>
    <div class="af-days-chart">
      <div class="af-days-axis" aria-hidden="true">
        <span>{{ number(top) }}</span><span>{{ number(top / 2) }}</span
        ><span>0</span>
      </div>
      <div
        class="af-days-plot"
        :class="{ 'af-days-many': days.length > 92 }"
        role="group"
        tabindex="0"
        :aria-label="spoken"
        @pointermove="readUnder"
        @click="(event) => (readUnder(event), pickRead(event))"
        @keydown.enter.prevent="pickRead"
        @keydown.space.prevent="pickRead"
        @pointerleave="readAt = null"
        @blur="readAt = null"
        @keydown.left.prevent="readNext(-1)"
        @keydown.right.prevent="readNext(1)"
      >
        <div
          v-for="(d, i) in days"
          :key="+d.at"
          class="af-days-day"
          :class="{
            'af-days-read': i === readAt,
            'af-days-some': d.total,
            'af-days-picked': picked && +picked === +d.at,
            'af-days-dimmed': picked && +picked !== +d.at,
          }"
        >
          <div v-if="d.total" class="af-days-bar" :style="{ height: (d.total / top) * 100 + '%' }">
            <template v-for="part in parts" :key="part.key">
              <div v-if="d[part.key]" :class="PILL[part.tone]" :style="{ flexGrow: d[part.key] }"></div>
            </template>
          </div>
        </div>
        <!-- on the side of the day with room for it -->
        <div
          v-if="read"
          class="af-days-tip"
          :style="middleOf(readAt) > 50 ? { right: 100 - middleOf(readAt) + '%' } : { left: middleOf(readAt) + '%' }"
        >
          <strong>{{ fullDay.format(read.at) }}</strong>
          <div v-for="part in parts" :key="part.key">
            <i :class="PILL[part.tone]"></i>{{ part.label }}<span>{{ countOf(read, part) }}</span>
          </div>
        </div>
      </div>
      <div class="af-days-times" aria-hidden="true">
        <span v-for="d in named" :key="+d.at" :style="{ left: middleOf(d.i) + '%' }">{{ day.format(d.at) }}</span>
      </div>
    </div>
    <!-- (in a box : a table takes its rows' height whatever it is given, and made the page longer) -->
    <div class="visually-hidden">
      <table>
        <caption>
          {{
            label
          }}
        </caption>
        <thead>
          <tr>
            <th></th>
            <th v-for="part in parts" :key="part.key">{{ part.label }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="d in days" :key="+d.at">
            <th>{{ fullDay.format(d.at) }}</th>
            <td v-for="part in parts" :key="part.key">{{ countOf(d, part) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.af-days-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1rem;
  margin-bottom: 1rem;
  font-size: 0.8125rem;
}
i {
  display: inline-block;
  width: 0.625rem;
  height: 0.625rem;
  margin-right: 0.375rem;
  border-radius: 2px;
}
.af-days-chart {
  display: grid;
  grid-template: 11rem 1.125rem / auto minmax(0, 1fr);
  gap: 0.25rem 0.5rem;
}
.af-days-axis {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  /* the first and last label's middle on their line */
  margin: -0.5rem 0;
  text-align: right;
  font-size: 0.75rem;
  line-height: 1rem;
  font-variant-numeric: tabular-nums;
  color: var(--bs-secondary-color);
}
/* its lines : the top, the middle and the bottom */
.af-days-plot {
  position: relative;
  display: flex;
  cursor: pointer;
  border-block: 1px solid var(--bs-border-color);
  background: linear-gradient(var(--bs-border-color), var(--bs-border-color)) center / 100% 1px no-repeat;
}
.af-days-day {
  display: flex;
  flex: 1 1 0;
  align-items: flex-end;
  justify-content: center;
  min-width: 0;
  padding: 0 1px;
}
.af-days-dimmed .af-days-bar {
  opacity: 0.3;
}
.af-days-read,
.af-days-picked {
  background: color-mix(in srgb, var(--bs-secondary-color) 12%, transparent);
}
.af-days-bar {
  display: flex;
  flex-direction: column-reverse;
  gap: 2px;
  width: 70%;
  max-width: 1.5rem;
}
/* (many days : their bars side by side, or none would be seen) */
.af-days-many .af-days-day {
  padding: 0;
}
.af-days-many .af-days-bar {
  width: 100%;
}
.af-days-bar > div {
  flex-basis: 0;
  min-height: 2px;
}
.af-days-bar > div:last-child {
  border-radius: 4px 4px 0 0;
}
.af-days-times {
  position: relative;
  grid-column: 2;
  font-size: 0.75rem;
  line-height: 1.125rem;
  color: var(--bs-secondary-color);
}
.af-days-times span {
  position: absolute;
  transform: translateX(-50%);
  white-space: nowrap;
}
.af-days-tip {
  position: absolute;
  z-index: 1;
  top: 0;
  margin: 0 0.75rem;
  padding: 0.25rem 0.625rem;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
  background: var(--bs-body-bg);
  white-space: nowrap;
  font-size: 0.8125rem;
  pointer-events: none;
}
.af-days-tip div {
  display: flex;
  align-items: center;
}
.af-days-tip span {
  margin-left: auto;
  padding-left: 1rem;
  font-variant-numeric: tabular-nums;
}
</style>
