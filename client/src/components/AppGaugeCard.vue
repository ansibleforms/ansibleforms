<script setup>
/******************************************************************/
/*                                                                */
/*  AppGaugeCard : how much of something is used, as a card of a  */
/*  dashboard (Compute, Memory, Runners, Storage ...) : its title, */
/*  the number in large, a bar, a line about it, then its last    */
/*  minutes as a chart, and its facts. In a grid (.af-gauge-cards).*/
/*                                                                */
/*  @props:                                                       */
/*      icon, title: String                                       */
/*      to: String - where the title leads ; none : no link       */
/*      hint: String - the title's tooltip                        */
/*      value: String - the number                                */
/*      percent: Number - how full the bar is ; null : empty,     */
/*             left out : no bar                                  */
/*      level: String - ok, warning or error : the bar's colour   */
/*      badge: String - what the level means, said at the top     */
/*             right when it is not ok                            */
/*      detail: String - the line under the bar                   */
/*      detailEnd: String - at that line's right                  */
/*      chartTitle: String, chart: Object - the chart's heading   */
/*             and its props (AppUsageChart)                      */
/*                                                                */
/******************************************************************/
defineProps({
  icon: { type: String, required: true },
  title: { type: String, required: true },
  to: { type: String, default: null },
  hint: { type: String, default: null },
  value: { type: String, required: true },
  percent: { type: Number, default: undefined },
  level: { type: String, default: 'ok' },
  badge: { type: String, default: '' },
  detail: { type: String, default: '' },
  detailEnd: { type: String, default: '' },
  chartTitle: { type: String, default: '' },
  chart: { type: Object, default: null },
});
</script>

<template>
  <div class="card af-gauge-card">
    <div class="card-body">
      <div class="d-flex align-items-center justify-content-between gap-2 mb-2">
        <span class="fw-bold text-truncate" :title="hint"
          ><FaIcon :icon="icon" class="me-2" /><router-link v-if="to" :to="to">{{ title }}</router-link
          ><template v-else>{{ title }}</template></span
        >
        <!-- not by the bar's colour alone -->
        <span
          v-if="level !== 'ok'"
          class="badge flex-shrink-0"
          :class="level === 'error' ? 'text-bg-danger' : 'text-bg-warning'"
          ><FaIcon icon="triangle-exclamation" class="me-1" />{{ badge }}</span
        >
      </div>
      <div class="af-gauge-value">{{ value }}</div>
      <AppUsageBar
        v-if="percent !== undefined"
        class="mt-2"
        :percent="percent"
        :level="level"
        :label="title"
        :text="value"
      />
      <div class="d-flex justify-content-between gap-2 text-body-secondary mt-2">
        <span>{{ detail }}</span><span v-if="detailEnd">{{ detailEnd }}</span>
      </div>
      <template v-if="chart">
        <div class="fw-bold mt-4 af-gauge-history">{{ chartTitle }}</div>
        <AppUsageChart v-bind="chart" :label="title" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.af-gauge-card {
  --af-usage: #257de0;
}
[data-bs-theme='dark'] .af-gauge-card {
  --af-usage: #338ced;
}
.af-gauge-value {
  font-size: 2.5rem;
  font-weight: 600;
  line-height: 1.2;
}
.af-gauge-history {
  margin-bottom: 0.75rem;
}
</style>
