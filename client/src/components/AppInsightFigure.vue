<script setup>
/******************************************************************/
/*                                                                */
/*  AppInsightFigure : a figure of a period (the Insights pages,  */
/*  the Summary) : its label, its number, and how it moved since  */
/*  the period before ; or one of now (Storage), with a note.     */
/*                                                                */
/*  @props:                                                       */
/*      figure: Object - { label, value } ; and what compares it  */
/*             with the period before : now, before (numbers),    */
/*             beforeText, rate, better (figureChange)            */
/*      days: Number - the period, in days ; none with a note     */
/*      compared: Boolean - whether the period before is known :  */
/*             a dash with nothing to compare                     */
/*      kept: Boolean - whether all of that period is kept ; not, */
/*             the dash says so                                   */
/*                                                                */
/*  @slots:                                                       */
/*      note - the small line under the number, in place of how   */
/*             it moved                                           */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { figureChange } from '@/lib/insights';

const props = defineProps({
  figure: { type: Object, required: true },
  days: { type: Number, default: 0 },
  compared: { type: Boolean, default: false },
  kept: { type: Boolean, default: false },
});
const { t, locale } = useI18n();
// { change (its text), tone (a class), title }, change '' with nothing to compare
const versus = computed(() => {
  const change = figureChange(props.figure);
  if (!change) return { change: '' };
  const { by, unit, tone } = change;
  const signed = (options) => new Intl.NumberFormat(locale.value, { signDisplay: 'exceptZero', ...options }).format(by);
  return {
    change:
      unit === 'points'
        ? t('insights.points', { n: signed() })
        : signed(unit === 'percent' ? { style: 'percent' } : {}),
    tone: { good: 'text-success', bad: 'text-danger' }[tone],
    title: t('insights.before', { n: props.days, value: props.figure.beforeText }),
  };
});
</script>

<template>
  <div>
    <div class="fw-bold text-truncate">{{ figure.label }}</div>
    <div class="af-insight-figure">{{ figure.value }}</div>
    <div v-if="$slots.note" class="af-insight-versus text-truncate"><slot name="note"></slot></div>
    <!-- since the period before ; a dash when not all of it is kept -->
    <div v-else class="af-insight-versus text-truncate" :title="versus.title">
      <template v-if="versus.change">
        <span class="fw-semibold" :class="versus.tone">{{ versus.change }}</span>
        <span class="af-insight-versus-words ms-1">{{ t('insights.versus') }}</span>
      </template>
      <span v-else-if="compared" :title="kept ? null : t('insights.noPrevious')">–</span>
    </div>
  </div>
</template>
