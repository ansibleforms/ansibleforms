<script setup>
/******************************************************************/
/*                                                                */
/*  AppUsageChart : how much of something was used over the last  */
/*  minutes, as a line from 0 to 100 % (the Compute and the Memory */
/*  pages). The line takes the whole width, from the oldest  */
/*  sample to now, whose times are under it. The pointer over it, or the arrow keys, read a   */
/*  moment : its time and its value.                              */
/*                                                                */
/*  @props:                                                       */
/*      points: Array - { at, value }, the oldest first : when    */
/*             (ISO) and the percentage                           */
/*      label: String - what it shows, for a screen reader        */
/*      max: Number - the top of the chart, for values that are   */
/*             no percentage (a runner's jobs)                    */
/*      mark: Number - a value with a dashed line (the slots)     */
/*      format: Function - a value as the tip says it ; none : a  */
/*             percentage                                         */
/*                                                                */
/******************************************************************/
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';

const props = defineProps({
  points: { type: Array, default: () => [] },
  label: { type: String, default: '' },
  max: { type: Number, default: null },
  mark: { type: Number, default: null },
  format: { type: Function, default: null },
});
const { t, locale } = useI18n();

// ─── the line : in hundredths of the chart, so it takes any width ─────────────

const top = computed(() => props.max ?? 100);
const yOf = (value) => 100 - (value / top.value) * 100;
const placed = computed(() => {
  const start = Date.parse(props.points[0]?.at);
  // one sample only : at the start, the line comes with the next
  const span = Date.parse(props.points.at(-1)?.at) - start || 1;
  return props.points.map((p) => ({ ...p, x: ((Date.parse(p.at) - start) / span) * 100, y: yOf(p.value) }));
});
const line = computed(() => placed.value.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(''));
const area = computed(() => (placed.value.length ? `${line.value}L100 100L${placed.value[0].x.toFixed(2)} 100Z` : ''));

// ─── the moment read ──────────────────────────────────────────────────────────

const number = (n) => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(n);
const say = (n) => (props.format ? props.format(n) : number(n) + ' %');
// the scale : its top, its middle (none between two whole numbers) and 0
const ticks = computed(() =>
  props.max === null ? ['100 %', '50', '0'] : [number(top.value), top.value % 2 ? '' : number(top.value / 2), '0'],
);
// the point read : its time, so it stays the same one as the chart moves on
const readAt = ref(null);
const read = computed(() => placed.value.find((p) => p.at === readAt.value) || null);
/**
 * Reads the point nearest to the pointer.
 *
 * Args:
 *   event (PointerEvent): the pointer's move over the chart.
 */
function readNearest(event) {
  const box = event.currentTarget.getBoundingClientRect();
  const x = ((event.clientX - box.left) / box.width) * 100;
  let nearest = null;
  for (const p of placed.value) if (!nearest || Math.abs(p.x - x) < Math.abs(nearest.x - x)) nearest = p;
  readAt.value = nearest?.at ?? null;
}
/**
 * Reads the point before or after the one read ; from none, the last.
 *
 * Args:
 *   by (number): -1 or 1.
 */
function readNext(by) {
  const at = placed.value.findIndex((p) => p.at === readAt.value);
  const next = at < 0 ? placed.value.length - 1 : Math.min(placed.value.length - 1, Math.max(0, at + by));
  readAt.value = placed.value[next]?.at ?? null;
}
// said by a screen reader : the moment read, else the last and the highest
const spoken = computed(() => {
  if (read.value) return `${props.label}: ${Time.format(read.value.at, 'HH:mm:ss')}, ${say(read.value.value)}`;
  if (!placed.value.length) return props.label;
  const highest = Math.max(...placed.value.map((p) => p.value));
  return `${props.label}: ${say(placed.value.at(-1).value)}, ${t('resourcesPage.highest', { value: say(highest) })}`;
});
</script>

<template>
  <div class="af-usage-chart">
    <div class="af-usage-axis" aria-hidden="true">
      <span v-for="(tick, i) in ticks" :key="i">{{ tick }}</span>
    </div>
    <div
      class="af-usage-plot"
      role="img"
      tabindex="0"
      :aria-label="spoken"
      @pointermove="readNearest"
      @pointerleave="readAt = null"
      @blur="readAt = null"
      @keydown.left.prevent="readNext(-1)"
      @keydown.right.prevent="readNext(1)"
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <line v-for="y in [0, 50, 100]" :key="y" class="af-usage-grid" x1="0" x2="100" :y1="y" :y2="y" />
        <line v-if="mark !== null" class="af-usage-mark" x1="0" x2="100" :y1="yOf(mark)" :y2="yOf(mark)" />
        <path class="af-usage-area" :d="area" />
        <path class="af-usage-line" :d="line" />
      </svg>
      <!-- the first samples are still to come -->
      <div v-if="placed.length < 2" class="af-usage-none">{{ t('resourcesPage.collecting') }}</div>
      <template v-if="read">
        <span class="af-usage-hair" :style="{ left: read.x + '%' }"></span>
        <span class="af-usage-dot" :style="{ left: read.x + '%', top: read.y + '%' }"></span>
        <!-- on the side of the moment with room for it -->
        <span class="af-usage-tip" :style="read.x > 50 ? { right: 100 - read.x + '%' } : { left: read.x + '%' }"
          ><strong>{{ say(read.value) }}</strong> {{ Time.format(read.at, 'HH:mm:ss') }}</span
        >
      </template>
    </div>
    <!-- from when to when, under the line's two ends -->
    <div class="af-usage-times" aria-hidden="true">
      <template v-if="placed.length > 1"
        ><span>{{ Time.format(placed[0].at, 'HH:mm:ss') }}</span
        ><span>{{ t('resourcesPage.now') }}</span></template
      >
    </div>
  </div>
</template>

<style scoped>
.af-usage-chart {
  display: grid;
  grid-template: 7.375rem 1.125rem / auto minmax(0, 1fr);
  gap: 0.25rem 0.5rem;
}
.af-usage-times {
  grid-column: 2;
  display: flex;
  justify-content: space-between;
  font-size: 0.75rem;
  line-height: 1.125rem;
  color: var(--bs-secondary-color);
}
.af-usage-axis {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  /* the first and last label's middle on their line */
  margin: -0.5rem 0;
  text-align: right;
  font-size: 0.75rem;
  color: var(--bs-secondary-color);
}
.af-usage-plot {
  position: relative;
}
svg {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.af-usage-grid {
  stroke: var(--bs-border-color);
  stroke-width: 1px;
  vector-effect: non-scaling-stroke;
}
.af-usage-mark {
  stroke: var(--bs-secondary-color);
  stroke-width: 1px;
  stroke-dasharray: 4 4;
  vector-effect: non-scaling-stroke;
}
.af-usage-line {
  fill: none;
  stroke: var(--af-usage);
  stroke-width: 2px;
  stroke-linejoin: round;
  stroke-linecap: round;
  vector-effect: non-scaling-stroke;
}
.af-usage-area {
  fill: var(--af-usage);
  opacity: 0.12;
}
.af-usage-none {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--bs-secondary-color);
}
.af-usage-hair {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 1px solid var(--bs-secondary-color);
  pointer-events: none;
}
.af-usage-dot {
  position: absolute;
  width: 0.625rem;
  height: 0.625rem;
  margin: -0.3125rem 0 0 -0.3125rem;
  border: 2px solid var(--bs-body-bg);
  border-radius: 50%;
  background: var(--af-usage);
  pointer-events: none;
}
.af-usage-tip {
  position: absolute;
  top: 0;
  margin: 0 0.5rem;
  padding: 0.15rem 0.5rem;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
  background: var(--bs-body-bg);
  white-space: nowrap;
  font-size: 0.8125rem;
  pointer-events: none;
}
</style>
