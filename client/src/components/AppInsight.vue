<script setup>
/******************************************************************/
/*                                                                */
/*  AppInsight : a page of Observability > Insights (Statistics,  */
/*  Host changes, Host failures, Deliveries) or a log (the audit  */
/*  log, the server log) : its four figures, its chart by day and */
/*  its table, for the period picked.                             */
/*                                                                */
/*  @props:                                                       */
/*      insight: Object - what it shows (useInsight)              */
/*      name: String - its address and its list                   */
/*             (lib/listSkeleton.js)                              */
/*      icon: String                                              */
/*      words: String - its texts (title, description, chart,     */
/*             failedLoad), a key of the locales                  */
/*      figures: Array - { label, value }, a card each ; and what */
/*             compares it with the period before : now, before   */
/*             (numbers), beforeText, rate, better (figureChange) */
/*      parts: Array - the chart's (AppDayChart)                  */
/*      counts: Array - what it counts : { at, a count for each   */
/*             part }                                             */
/*      rows: Number - the table's rows, those of every day ;     */
/*             none : the table reads its own (a log), and shows  */
/*             whether the figures could be read or not           */
/*      refresh: Function - what Refresh does ; none : the        */
/*             insight read again                                 */
/*                                                                */
/*  @slots:                                                       */
/*      default - the table, drawn once the data is read          */
/*      controls - the table's on the title line, when it does    */
/*             not put them there itself (AppLinkedTable)         */
/*      footer - its pager, likewise                              */
/*                                                                */
/*  A day clicked shows only its rows and figures, a row clicked  */
/*  only its figures and days ; the same one again, or a click    */
/*  on neither (nor on a control), shows all.                     */
/*                                                                */
/******************************************************************/
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { countsIn } from '@/lib/period';
import { rememberListRows } from '@/lib/listSkeleton';
import { tableButtons } from '@/lib/titleButtons';
import { useClickAway } from '@/composables/useClickAway';

const props = defineProps({
  insight: { type: Object, required: true },
  name: { type: String, required: true },
  icon: { type: String, required: true },
  words: { type: String, required: true },
  figures: { type: Array, required: true },
  parts: { type: Array, required: true },
  counts: { type: Array, required: true },
  rows: { type: Number, default: null },
  refresh: { type: Function, default: null },
});
const { t, locale } = useI18n();
// (the same one as long as the page is open)
const { authenticated, data, periodKey, period, keptDays, shownPeriod, loading, failed, load, day, row, clearPicks } =
  props.insight;
const { previous, compared, before, versusWords, titleOf, wallOf } = props.insight;

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
// by day, or the hours of a single one
const byHour = computed(() => shownPeriod.value.days === 1);
const chartTitle = computed(() => titleOf(t(`${props.words}.chart`)));
const bars = computed(() =>
  countsIn(
    props.counts,
    props.parts.map((part) => part.key),
    shownPeriod.value,
    wallOf,
  ),
);
// (a day or a row picked has no period before it)
const whole = computed(() => !day.value && row.value === null);

// ─── the day picked ───────────────────────────────────────────────────────────

const pickDay = (at) => (day.value = +at === +(day.value || 0) ? null : at);
useClickAway(() => day.value || row.value !== null, clearPicks);
// its grey rows the next time : as many as now (a log's table says its own)
watch(data, () => props.rows !== null && rememberListRows(props.name, Math.min(props.rows, 25), props.rows), {
  flush: 'post',
});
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
        <AppPeriodSelect v-model="periodKey" :kept="keptDays" />
        <!-- the table's own controls come with it : their grey ones until then -->
        <slot name="controls">
          <AppSkeleton
            v-if="!data && !failed"
            shape="buttons"
            :widths="tableButtons(name, { selectable: false })"
            :delay="0"
          />
        </slot>
      </template>
      <template #actions>
        <AppRefreshButton :action="refresh || load" :label="t('health.refresh')" />
      </template>
      <!-- the last ones only : the figures and the chart are theirs too, unless the server counted them -->
      <template v-if="data?.more && !insight.counted" #aboveCard>
        <div class="alert alert-info py-2">{{ t('insights.lastRows', { n: number(rows) }) }}</div>
      </template>
      <div v-if="!data && failed && rows !== null" class="text-center text-muted py-4 fw-bold">
        {{ t(`${words}.failedLoad`) }}
      </div>
      <AppSkeleton v-else-if="!data && !failed" shape="insight" :list="name" />
      <!-- the last ones stay, dimmed, while another period is read -->
      <div v-else class="af-insight" :class="{ 'af-insight-loading': loading && shownPeriod !== period }">
        <div v-if="data" class="af-insight-figures" :style="{ '--af-figures': figures.length }">
          <div v-for="f in figures" :key="f.label" class="card">
            <div class="card-body">
              <AppInsightFigure
                :figure="f"
                :range="before"
                :versusWords="versusWords"
                :compared="compared && whole"
                :kept="!!previous"
              />
            </div>
          </div>
        </div>
        <div v-if="data" class="card">
          <div class="card-body">
            <h6 class="fw-bold">{{ chartTitle }}</h6>
            <AppDayChart
              :days="bars"
              :parts="parts"
              :label="chartTitle"
              :hours="byHour"
              :picked="day"
              @pick="pickDay"
            />
          </div>
        </div>
        <div class="card">
          <div class="card-body"><slot></slot></div>
        </div>
      </div>
      <template v-if="$slots.footer" #footer><slot name="footer"></slot></template>
    </AppSettings>
  </AppSettingsPage>
</template>
