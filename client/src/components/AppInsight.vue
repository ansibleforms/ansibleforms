<script setup>
/******************************************************************/
/*                                                                */
/*  AppInsight : a page of Observability > Insights (Statistics,  */
/*  Host changes, Host failures, Deliveries) : its four figures,  */
/*  its chart by day and its table, for the period picked.        */
/*                                                                */
/*  @props:                                                       */
/*      insight: Object - what it shows (useInsight)              */
/*      name: String - its address and its list                   */
/*             (lib/listSkeleton.js)                              */
/*      icon: String                                              */
/*      words: String - its texts (title, description, perDay,    */
/*             failedLoad), a key of the locales                  */
/*      figures: Array - { label, value }, a card each ; and what */
/*             compares it with the period before : now, before   */
/*             (numbers), beforeText, rate, better (figureChange) */
/*      parts: Array - the chart's (AppDayChart)                  */
/*      counts: Array - what it counts : { at, a count for each   */
/*             part }                                             */
/*      rows: Number - the table's rows, those of every day       */
/*                                                                */
/*  @slots:                                                       */
/*      default - the table, drawn once the data is read          */
/*                                                                */
/*  A day clicked shows only its rows and figures, a row clicked  */
/*  only its figures and days ; the same one again, or a click    */
/*  on neither (nor on a control), shows all.                     */
/*                                                                */
/******************************************************************/
import { computed, onBeforeUnmount, onMounted, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { countsByDay } from '@/lib/insights';
import { rememberListRows } from '@/lib/listSkeleton';
import { tableButtons } from '@/lib/titleButtons';

const props = defineProps({
  insight: { type: Object, required: true },
  name: { type: String, required: true },
  icon: { type: String, required: true },
  words: { type: String, required: true },
  figures: { type: Array, required: true },
  parts: { type: Array, required: true },
  counts: { type: Array, required: true },
  rows: { type: Number, required: true },
});
const { t, locale } = useI18n();
// (the same one as long as the page is open)
const { authenticated, data, days, shownDays, loading, failed, load, day, row, clearPicks, previous, compared } =
  props.insight;

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
const byDay = computed(() =>
  countsByDay(
    props.counts,
    props.parts.map((part) => part.key),
    shownDays.value,
  ),
);
// (a day or a row picked has no period before it)
const whole = computed(() => !day.value && row.value === null);

// ─── the day picked ───────────────────────────────────────────────────────────

const pickDay = (at) => (day.value = +at === +(day.value || 0) ? null : at);
// what a click on keeps the picks : the rows, and whatever does something of its own
const KEEPS = '.af-table tbody tr[role="button"], a, button, input, select, label, th, .dropdown-menu, .pagination';
const clickedAway = (event) => (day.value || row.value !== null) && !event.target.closest?.(KEEPS) && clearPicks();
const escaped = (event) => event.key === 'Escape' && clearPicks();
onMounted(() => {
  document.addEventListener('click', clickedAway);
  document.addEventListener('keydown', escaped);
});
onBeforeUnmount(() => {
  document.removeEventListener('click', clickedAway);
  document.removeEventListener('keydown', escaped);
});
// its grey rows the next time : as many as now
watch(data, () => rememberListRows(props.name, Math.min(props.rows, 25), props.rows), { flush: 'post' });
</script>

<template>
  <AppSettingsPage>
    <AppSettings
      v-if="authenticated"
      :icon="icon"
      :title="t(`${words}.title`)"
      :description="t(`${words}.description`)"
      bare
    >
      <template #headerActions>
        <AppPeriodSelect v-model="days" />
        <!-- the table's own controls come with it : their grey ones until then -->
        <AppSkeleton
          v-if="!data && !failed"
          shape="buttons"
          :widths="tableButtons(name, { selectable: false })"
          :delay="0"
        />
      </template>
      <template #actions>
        <AppRefreshButton :action="load" :label="t('health.refresh')" />
      </template>
      <!-- the last ones only : the figures and the chart are theirs too -->
      <template v-if="data?.more" #aboveCard>
        <div class="alert alert-info py-2">{{ t('insights.lastRows', { n: number(rows) }) }}</div>
      </template>
      <div v-if="!data && failed" class="text-center text-muted py-4 fw-bold">{{ t(`${words}.failedLoad`) }}</div>
      <AppSkeleton v-else-if="!data" shape="insight" :list="name" />
      <!-- the last ones stay, dimmed, while another period is read -->
      <div v-else class="af-insight" :class="{ 'af-insight-loading': loading }">
        <div class="af-insight-figures" :style="{ '--af-figures': figures.length }">
          <div v-for="f in figures" :key="f.label" class="card">
            <div class="card-body">
              <AppInsightFigure :figure="f" :days="shownDays" :compared="compared && whole" :kept="!!previous" />
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-body">
            <h6 class="fw-bold">{{ t(`${words}.perDay`) }}</h6>
            <AppDayChart :days="byDay" :parts="parts" :label="t(`${words}.perDay`)" :picked="day" @pick="pickDay" />
          </div>
        </div>
        <div class="card">
          <div class="card-body"><slot></slot></div>
        </div>
      </div>
    </AppSettings>
  </AppSettingsPage>
</template>
