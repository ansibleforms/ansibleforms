<script setup>
/******************************************************************/
/*                                                                */
/*  A job's status as the app's standard pill (styles/tables.scss,*/
/*  .af-pill) : the same colours wherever a job shows its status  */
/*  - the jobs list, a job's page, a form's running job, an AWX   */
/*  workflow. Running blue, success green, failed red, waiting    */
/*  for an approval orange, stopped amber, abandoned (what ran it */
/*  is gone) and anything else grey ; the label translated, a     */
/*  status without a translation capitalized.                     */
/*                                                                */
/*  @props:                                                       */
/*      status: String - the job's status (AWX's too)             */
/*      label: String - another text than the status's            */
/*      tone: String - a PILL colour instead of the status's (a   */
/*         job's type : grey)                                     */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { PILL } from '@/lib/tableCells';

const props = defineProps({
  status: { type: String, default: '' },
  label: { type: String, default: '' },
  tone: { type: String, default: '' },
});
const { t, te } = useI18n();

// the colour of each status : the app's, and AWX's own words for the same
const STATUS_TONE = {
  running: 'blue',
  pending: 'blue',
  waiting: 'blue',
  success: 'green',
  successful: 'green',
  failed: 'red',
  error: 'red',
  // waiting on a person, not stopped : its own colour, apart from aborted's amber
  approve: 'orange',
  // paused after a step, waiting for Resume or Abort : a person's turn as well
  paused: 'orange',
  warning: 'amber',
  aborted: 'amber',
  rejected: 'amber',
  // nobody stopped it : what ran it is gone (a restarted or dead RTE or node), apart from aborted
  abandoned: 'grey',
  canceled: 'amber',
};
const colour = computed(() => PILL[props.tone || STATUS_TONE[props.status] || 'grey']);
const text = computed(() => {
  if (props.label) return props.label;
  for (const key of [`jobs.statusLabel.${props.status}`, `jobs.menu.${props.status}`]) if (te(key)) return t(key);
  // a status without a translation (AWX's own words) : capitalized as the others
  return props.status ? props.status.charAt(0).toUpperCase() + props.status.slice(1) : '';
});
</script>

<template>
  <span class="badge rounded-pill fw-semibold af-pill" :class="colour"
    ><span class="af-pill-label">{{ text }}</span></span
  >
</template>
