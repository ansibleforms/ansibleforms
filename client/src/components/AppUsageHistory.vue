<script setup>
/******************************************************************/
/*                                                                */
/*  AppUsageHistory : a page of Observability > Resources or      */
/*  Connections with what is kept (Compute, Memory, Network,      */
/*  Runners, Builders) : what is used now                         */
/*  and today's figures against the day before, the last days as  */
/*  a chart and a table of the day. A day clicked shows its own   */
/*  figures, hours and table, the one of now dimmed ; All days,   */
/*  Escape or a click beside shows today again.                   */
/*                                                                */
/*  @props:                                                       */
/*      name: String - its address and its list                   */
/*             (lib/listSkeleton.js)                              */
/*      icon, title, description: String                          */
/*      history: Object - its days (useUsageDays)                 */
/*      live: Object - what it uses now, as read (useLiveRead)    */
/*      figures: Array - as AppInsightFigure's ; notes, what its  */
/*             small line says of now, none on a day picked ;     */
/*             fact, what it says of the day shown ;              */
/*             present, one of now only ; hint, its tooltip       */
/*      parts, max, format: the chart's (AppDayChart)             */
/*      bar: Function - (hours) => a bar of the chart : a number  */
/*             for each part, and total                           */
/*      perDay, perHour: String - the chart's title               */
/*      rows: Number - the table's rows                           */
/*      tableRead: Boolean - whether those are read, when the     */
/*             page reads them by itself                          */
/*                                                                */
/*  @emits:                                                       */
/*      refresh - Refresh pressed, for what else the page reads   */
/*                                                                */
/*  @slots:                                                       */
/*      default - the table, drawn once all is read               */
/*                                                                */
/******************************************************************/
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { rememberListRows } from '@/lib/listSkeleton';
import { tableButtons } from '@/lib/titleButtons';
import { hoursOf } from '@/lib/usageDays';

const props = defineProps({
  name: { type: String, required: true },
  icon: { type: String, required: true },
  title: { type: String, required: true },
  description: { type: String, required: true },
  history: { type: Object, required: true },
  live: { type: Object, required: true },
  figures: { type: Array, required: true },
  parts: { type: Array, required: true },
  max: { type: Number, default: null },
  format: { type: Function, default: null },
  bar: { type: Function, required: true },
  perDay: { type: String, required: true },
  perHour: { type: String, required: true },
  rows: { type: Number, required: true },
  tableRead: { type: Boolean, default: true },
});
const emit = defineEmits(['refresh']);
const { t } = useI18n();
// (the same ones as long as the page is open)
const { data, failed, load, chartDays, day, pickDay, clearDay, shown, dayText } = props.history;
const { authenticated, data: now, failed: liveFailed, load: loadLive } = props.live;

const ready = computed(() => !!data.value && !!now.value && props.tableRead);
const refresh = () => {
  emit('refresh');
  return Promise.all([loadLive(true), load(true)]);
};
// ─── the chart : the days, or the hours of the one picked ─────────────────────
const bars = computed(() =>
  (day.value ? hoursOf(shown.value) : chartDays.value).map((d) => ({ at: d.at, ...props.bar(d.hours) })),
);
const chartTitle = computed(() => (day.value ? `${props.perHour}, ${dayText.value}` : props.perDay));
// its grey rows the next time : as many as now
watch(
  () => ready.value && props.rows,
  (rows) => rows !== false && rememberListRows(props.name, Math.min(rows, 25), rows),
);
</script>

<template>
  <AppSettingsPage>
    <AppSettings v-if="authenticated" :icon="icon" :title="title" :description="description" bare>
      <template #headerActions>
        <!-- the table's own controls come with it : their grey ones until then -->
        <AppSkeleton
          v-if="!ready && !failed && !liveFailed"
          shape="buttons"
          :widths="tableButtons(name, { selectable: false })"
          :delay="0"
        />
      </template>
      <template #actions>
        <AppRefreshButton :action="refresh" :label="t('health.refresh')" />
      </template>
      <div v-if="!ready && (failed || liveFailed)" class="text-center text-muted py-4 fw-bold">
        <slot name="failed"></slot>
      </div>
      <AppSkeleton v-else-if="!ready" shape="usage" :list="name" />
      <div v-else class="af-insight">
        <div class="af-insight-figures" :style="{ '--af-figures': figures.length }">
          <div v-for="f in figures" :key="f.label" class="card" :class="{ 'af-usage-past': f.present && day }">
            <div class="card-body">
              <AppInsightFigure :figure="f" :title="f.hint">
                <template #note>
                  <span v-if="!f.present">{{ dayText }}</span>
                  <span v-if="f.fact">{{ f.fact }}</span>
                  <template v-if="!day">
                    <span v-for="note in f.notes" :key="note">{{ note }}</span>
                  </template>
                </template>
              </AppInsightFigure>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-body">
            <div class="d-flex justify-content-between gap-2">
              <h6 class="fw-bold text-truncate">{{ chartTitle }}</h6>
              <button v-if="day" class="btn btn-link af-usage-all" @click="clearDay">
                {{ t('usagePage.allDays') }}
              </button>
            </div>
            <AppDayChart
              :days="bars"
              :parts="parts"
              :label="chartTitle"
              :max="max"
              :format="format"
              :hours="!!day"
              @pick="pickDay"
            />
          </div>
        </div>
        <div class="card">
          <div class="card-body"><slot></slot></div>
        </div>
      </div>
    </AppSettings>
  </AppSettingsPage>
</template>

<style scoped>
/* what is of now only, on a day picked */
.af-usage-past {
  opacity: 0.5;
}
/* (on the title's line, no taller than it) */
.af-usage-all {
  height: 1.2rem;
  padding: 0;
  line-height: 1.2rem;
  white-space: nowrap;
}
</style>
