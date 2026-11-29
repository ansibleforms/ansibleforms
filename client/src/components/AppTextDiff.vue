<script setup>
/******************************************************************/
/*                                                                */
/*  The difference between two texts, line by line (lineDiff) :   */
/*  the lines removed in red with a -, the ones added in green    */
/*  with a +, the others as they are. The Designer's Diff (the    */
/*  changes since the last save) and its Restore (an earlier      */
/*  version against the text open) both draw it here.            */
/*                                                                */
/*  @props:                                                       */
/*      before: String - the text before                          */
/*      after: String - the text after                            */
/*      emptyText: String - what shows when nothing differs       */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { lineDiff, hasChanges } from '@/lib/lineDiff';

const props = defineProps({
  before: { type: String, default: '' },
  after: { type: String, default: '' },
  emptyText: { type: String, default: '' },
});

// the lines, and whether any differs
const lines = computed(() => lineDiff(props.before, props.after));
const changed = computed(() => hasChanges(lines.value));
// a line's marker : - removed, + added
const markerOf = (type) => (type === 'added' ? '+' : type === 'removed' ? '-' : ' ');
</script>
<template>
  <div class="diff-view">
    <template v-if="changed">
      <div v-for="(line, i) in lines" :key="'diff-' + i" class="diff-line" :class="'diff-' + line.type">
        <span class="diff-marker">{{ markerOf(line.type) }}</span>
        <span>{{ line.text }}</span>
      </div>
    </template>
    <div v-else class="text-muted p-3">{{ emptyText }}</div>
  </div>
</template>
<style scoped>
.diff-view {
  max-height: 60vh;
  overflow: auto;
  font-family: monospace;
  font-size: 0.85rem;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
}
.diff-line {
  white-space: pre;
  padding: 0 0.5rem;
  line-height: 1.5;
}
.diff-marker {
  display: inline-block;
  width: 1rem;
  user-select: none;
  color: var(--bs-secondary-color);
}
.diff-added {
  background-color: rgba(40, 167, 69, 0.15);
}
.diff-added .diff-marker {
  color: var(--bs-success);
}
.diff-removed {
  background-color: rgba(220, 53, 69, 0.15);
}
.diff-removed .diff-marker {
  color: var(--bs-danger);
}
</style>
