<script setup>
/******************************************************************/
/*                                                                */
/*  AppUsageBar : how full something is, as a bar under its       */
/*  number (AppGaugeCard, AppInsightFigure).                      */
/*                                                                */
/*  @props:                                                       */
/*      percent: Number - how full ; null : not known, empty      */
/*      level: String - ok, warning or error : its colour         */
/*      label: String - what it is of, for a screen reader        */
/*      text: String - its value in words                         */
/*                                                                */
/******************************************************************/
defineProps({
  percent: { type: Number, default: null },
  level: { type: String, default: 'ok' },
  label: { type: String, required: true },
  text: { type: String, default: '' },
});
</script>

<template>
  <div
    class="af-usage-bar"
    role="meter"
    :aria-label="label"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="percent ?? 0"
    :aria-valuetext="text"
  >
    <div :class="`af-usage-${level}`" :style="{ width: Math.min(100, percent ?? 0) + '%' }"></div>
  </div>
</template>

<style scoped>
.af-usage-bar {
  --af-usage: #257de0;
  height: 0.625rem;
  border-radius: 0.3125rem;
  background: var(--bs-secondary-bg);
  overflow: hidden;
}
[data-bs-theme='dark'] .af-usage-bar {
  --af-usage: #338ced;
}
.af-usage-bar > div {
  height: 100%;
  border-radius: 0.3125rem;
  transition: width 0.4s ease;
}
.af-usage-ok {
  background: var(--af-usage);
}
/* the Status page's (admin/status.vue) : solid, read on a white and on a dark card */
.af-usage-warning {
  background: #b37700;
}
.af-usage-error {
  background: #dc3545;
}
</style>
