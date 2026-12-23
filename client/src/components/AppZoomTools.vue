<script setup>
/******************************************************************/
/*                                                                */
/*  The zoom buttons of a graph's panel, a workflow's and the     */
/*  topology's : zoom out, the zoom (a click : actual size), zoom */
/*  in, the whole graph, full screen and back. In a row of the    */
/*  panel's own.                                                  */
/*                                                                */
/*  @props:                                                       */
/*      zoom: Number - the zoom now, 1 for actual size            */
/*      fullscreen: Boolean - the panel is full screen            */
/*  @emits:                                                       */
/*      zoom: the factor to zoom by                               */
/*      actual, fit, fullscreen: their button was clicked         */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

defineProps({
  zoom: { type: Number, required: true },
  fullscreen: { type: Boolean, default: false },
});
defineEmits(['zoom', 'actual', 'fit', 'fullscreen']);
const { t } = useI18n();
</script>

<template>
  <button
    type="button"
    class="awx-tool-btn af-frame-btn awx-tool-icon"
    :aria-label="t('workflow.zoomOut')"
    :title="t('workflow.zoomOut')"
    @click="$emit('zoom', 1 / 1.25)"
  >
    <FaIcon icon="minus" />
  </button>
  <button
    type="button"
    class="awx-tool-btn af-frame-btn awx-zoom"
    :title="t('workflow.actualSize')"
    @click="$emit('actual')"
  >
    {{ Math.round(zoom * 100) }}%
  </button>
  <button
    type="button"
    class="awx-tool-btn af-frame-btn awx-tool-icon"
    :aria-label="t('workflow.zoomIn')"
    :title="t('workflow.zoomIn')"
    @click="$emit('zoom', 1.25)"
  >
    <FaIcon icon="plus" />
  </button>
  <button type="button" class="awx-tool-btn af-frame-btn awx-fit" @click="$emit('fit')">
    <FaIcon icon="arrows-left-right-to-line" />{{ t('workflow.fitScreen') }}
  </button>
  <!-- full screen : its icon and its words, as Fit to screen -->
  <button type="button" class="awx-tool-btn af-frame-btn" @click="$emit('fullscreen')">
    <FaIcon :icon="fullscreen ? 'compress' : 'expand'" />{{
      fullscreen ? t('workflow.exitFullscreen') : t('workflow.fullscreen')
    }}
  </button>
</template>

<style scoped>
.awx-tool-btn {
  display: inline-flex;
  align-items: center;
  /* the row's height each, an icon's only (zoom out, zoom in) as tall as a worded one's */
  align-self: stretch;
  justify-content: center;
  /* the output toolbar's buttons' size (styles/jobOutput.scss), on the page and full screen */
  font-size: 0.9rem;
  gap: 0.375rem;
  padding: 0.3rem 0.6rem;
  /* its frame and colours : the framed toolbar button of styles/jobOutput.scss (af-frame-btn) */
  color: var(--bs-body-color);
}
.awx-tool-icon {
  padding: 0.3rem 0.5rem;
}
/* the zoom's buttons a group, the fit apart from it */
.awx-fit {
  margin-left: 1rem;
}
.awx-zoom {
  min-width: 3.5rem;
  justify-content: center;
  font-variant-numeric: tabular-nums;
}
</style>
