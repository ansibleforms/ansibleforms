<script setup>
/******************************************************************/
/*                                                                */
/*  The card of a conditional link under the pointer, on a        */
/*  workflow graph (the jobs page's AppAwxWorkflow, the           */
/*  designer's AppWorkflowEditor) : at the link's middle, it says */
/*  when the link is taken - on failure, if deploy = true. Above  */
/*  the link, under it when there is no room above, inside the    */
/*  graph ; it ignores the pointer, as a node's card does. Drawn  */
/*  inside the graph's <svg>, last so it is over the rest.        */
/*                                                                */
/*  @props:                                                       */
/*      link: Object - the hovered link ({ mx, my, trigger,       */
/*         condition }), null when none is                        */
/*      width: Number - the graph's width, the card kept within   */
/*      margin: Number - the room kept at the graph's sides       */
/*                                                                */
/******************************************************************/
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { conditionLinkText } from '@/lib/workflowEdges';

const props = defineProps({
  link: { type: Object, default: null },
  width: { type: Number, default: 0 },
  margin: { type: Number, default: 0 },
});
const { t } = useI18n();

// the card's height, and the room around its text
const CARD_H = 24;
const CARD_PAD = 16;

// what it says
const text = computed(() => conditionLinkText(t, props.link));
// the hidden text it is measured with, and its width (0 : not measured yet)
const measure = ref(null);
const cardWidth = ref(0);
watch(
  [() => props.link, text],
  async ([l]) => {
    // not drawn until measured : no card of the last condition's width, nor of none
    cardWidth.value = 0;
    if (!l) return;
    await nextTick();
    cardWidth.value = Math.ceil(measure.value?.getComputedTextLength?.() || 0) + CARD_PAD;
  },
  { immediate: true },
);

// the card above the link's middle (under it when there is no room above), inside the graph
const card = computed(() => {
  const l = props.link;
  if (!l || !cardWidth.value) return null;
  const w = cardWidth.value;
  const x = Math.max(props.margin, Math.min(l.mx - w / 2, props.width - props.margin - w));
  const above = l.my - 10 - CARD_H;
  return { x, y: above >= 0 ? above : l.my + 10, w };
});
</script>
<template>
  <g>
    <text ref="measure" class="af-link-card-text af-link-card-measure" x="0" y="0">{{ text }}</text>
    <g v-if="card" class="af-link-card">
      <rect :x="card.x" :y="card.y" :width="card.w" :height="CARD_H" rx="4" class="af-link-card-rect" />
      <text :x="card.x + CARD_PAD / 2" :y="card.y + 16" class="af-link-card-text">{{ text }}</text>
    </g>
  </g>
</template>
<style lang="scss" scoped>
/* over the graph, lifted by a shadow, the pointer passing through it to the link under it */
.af-link-card {
  pointer-events: none;
  filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.18));
}
.af-link-card-rect {
  fill: var(--bs-body-bg);
  stroke: var(--bs-border-color);
}
.af-link-card-text {
  fill: var(--bs-body-color);
  font-size: 0.75rem;
}
.af-link-card-measure {
  visibility: hidden;
  pointer-events: none;
}
</style>
