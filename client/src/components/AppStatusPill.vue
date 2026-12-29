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
import { PILL, STATUS_TONE } from '@/lib/tableCells';

const props = defineProps({
  status: { type: String, default: '' },
  label: { type: String, default: '' },
  tone: { type: String, default: '' },
});
const { t, te } = useI18n();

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
