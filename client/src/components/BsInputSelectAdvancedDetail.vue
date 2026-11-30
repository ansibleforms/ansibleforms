<script setup>
/******************************************************************/
/*                                                                */
/*  An enum row's detail (detailView row or split) : its          */
/*  template filled and rendered (detailTemplate, markdown with   */
/*  $(column) placeholders, sanitized), or the row on its side :  */
/*  a name and its value per column (detailColumns), a list of    */
/*  objects as a small table. See lib/enumDetail.js.              */
/*                                                                */
/*  @props:                                                       */
/*      value: any - the row                                      */
/*      template: String - the detailTemplate                     */
/*      columns: Array - the detailColumns                        */
/*                                                                */
/******************************************************************/

import { computed } from 'vue';
import { renderDetail, detailEntries } from '@/lib/enumDetail';

const props = defineProps({
  value: { type: [Object, Array, String, Number, Boolean], default: null },
  template: { type: String, default: '' },
  columns: { type: Array, default: () => [] },
});

const html = computed(() => (props.template ? renderDetail(props.template, props.value) : ''));
const entries = computed(() => (props.template ? [] : detailEntries(props.value, props.columns)));
</script>
<template>
  <div class="af-detail">
    <div v-if="template" class="af-detail-md" v-html="html"></div>
    <table v-else class="table table-sm table-borderless mb-0 af-detail-kv">
      <tbody>
        <tr v-for="e in entries" :key="e.key">
          <th v-if="e.key" class="af-detail-key">{{ e.key }}</th>
          <td>
            <div v-if="e.kind === 'table'" class="af-detail-scroll">
              <table class="table table-sm table-bordered mb-0 af-detail-sub">
                <thead>
                  <tr>
                    <th v-for="c in e.columns" :key="c">{{ c }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(r, ri) in e.rows" :key="ri">
                    <td v-for="(cell, ci) in r" :key="ci">{{ cell }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <span v-else class="af-detail-text">{{ e.text }}</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
<style scoped>
/* the detail's text wraps : the table it sits in cuts its cells to one line */
.af-detail {
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: start;
  cursor: auto;
}
.af-detail-md :deep(:last-child) {
  margin-bottom: 0;
}
/* the names : a column as narrow as they are, muted as the headers' */
.af-detail-key {
  width: 1%;
  white-space: nowrap;
  color: var(--bs-secondary-color);
  font-weight: bold;
  padding-inline-end: 1rem;
}
.af-detail-kv > tbody > tr > * {
  background: transparent;
  vertical-align: top;
}
.af-detail-text {
  white-space: pre-wrap;
}
.af-detail-sub {
  font-size: 0.875em;
}
/* a small table : its cells on one line, scrolled across when the room is narrow (the split's
   pane), not its words broken letter by letter */
.af-detail-scroll {
  overflow-x: auto;
}
.af-detail-sub th,
.af-detail-sub td {
  white-space: nowrap;
  overflow-wrap: normal;
}
/* a template's markdown table : as the app's tables, its cells padded and lined */
.af-detail-md :deep(table) {
  border-collapse: collapse;
  margin-bottom: 0.5rem;
  font-size: 0.875em;
}
.af-detail-md :deep(th),
.af-detail-md :deep(td) {
  border: var(--bs-border-width) solid var(--bs-border-color);
  padding: 0.25rem 0.5rem;
}
</style>
