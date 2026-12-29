<script setup>
/******************************************************************/
/*                                                                */
/*  AppInsightFigure : a figure of a period (the Insights pages,  */
/*  the Summary) : its label, its number, and how it moved since  */
/*  the period before ; or one of a day (Storage), with a note    */
/*  before how it moved since the day before.                     */
/*                                                                */
/*  @props:                                                       */
/*      figure: Object - { label, value } ; and what compares it  */
/*             with the period before : now, before (numbers),    */
/*             beforeText, rate, better, fine (figureChange) ;    */
/*             beforeTitle, what the change's tip says when that  */
/*             is no period ; count, how a change from none is    */
/*             said when no plain number says it (a duration) ;   */
/*             percent, for a bar under the number (AppUsageBar), */
/*             null an empty one, and its level ; warning, what a */
/*             high one says beside the note, in tone (a class)   */
/*      range: Object - the days it is compared with, { from, to } */
/*             (lib/period.js periodBefore) ; none with a note    */
/*      versusWords: String - what it is compared with, in words  */
/*             (lib/period.js versusText)                         */
/*      compared: Boolean - whether the period before is known :  */
/*             a dash with nothing to compare                     */
/*      kept: Boolean - whether all of that period is kept ; not, */
/*             the dash says so                                   */
/*                                                                */
/*  @slots:                                                       */
/*      note - on the small line under the number, before how it  */
/*             moved ; each part of it an element                 */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { figureChange } from '@/lib/insights';
import { rangeText } from '@/lib/period';

const props = defineProps({
  figure: { type: Object, required: true },
  range: { type: Object, default: null },
  versusWords: { type: String, default: '' },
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
        : unit === 'count' && props.figure.count
          ? `+${props.figure.count}`
          : signed(unit === 'percent' ? { style: 'percent', maximumFractionDigits: props.figure.fine ? 1 : 0 } : {}),
    tone: { good: 'text-success', bad: 'text-danger' }[tone],
    title:
      props.figure.beforeTitle ||
      (props.range ? `${rangeText(props.range, locale.value)}: ${props.figure.beforeText}` : null),
  };
});
</script>

<template>
  <div>
    <div class="fw-bold text-truncate">{{ figure.label }}</div>
    <div class="af-insight-figure">{{ figure.value }}</div>
    <AppUsageBar
      v-if="figure.percent !== undefined"
      class="af-insight-bar"
      :percent="figure.percent"
      :level="figure.level"
      :label="figure.label"
      :text="figure.value"
    />
    <div v-if="$slots.note" class="af-insight-versus af-insight-noted text-truncate">
      <slot name="note"></slot>
      <!-- not by the colour alone -->
      <span v-if="figure.warning" class="af-insight-warning fw-semibold" :class="figure.tone" :title="figure.warning"
        ><FaIcon icon="triangle-exclamation" /><span class="af-insight-versus-words ms-1">{{
          figure.warning
        }}</span></span
      >
      <span v-if="versus.change" :title="versus.title"
        ><span class="fw-semibold" :class="versus.tone">{{ versus.change }}</span
        ><span class="af-insight-versus-words ms-1">{{ versusWords }}</span></span
      >
    </div>
    <!-- since the period before ; a dash when not all of it is kept -->
    <div v-else class="af-insight-versus text-truncate" :title="versus.title">
      <template v-if="versus.change">
        <span class="fw-semibold" :class="versus.tone">{{ versus.change }}</span>
        <span class="af-insight-versus-words ms-1">{{ versusWords }}</span>
      </template>
      <span v-else-if="compared" :title="kept ? null : t('insights.noPrevious')">–</span>
    </div>
  </div>
</template>
