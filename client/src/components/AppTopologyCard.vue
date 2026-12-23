<script setup>
/******************************************************************/
/*                                                                */
/*  A runner or a builder of the Topology page's graph            */
/*  (AppTopology) : its name, its state or what it runs, what     */
/*  it is, then its release or why it is not connected.           */
/*                                                                */
/*  @props:                                                       */
/*      card: Object - { key, name, state, tone, pill,            */
/*             about, detail, older } ; older : what the warning  */
/*             before its release says, '' without one            */
/*      faded: Boolean - another card is under the pointer        */
/*  @emits:                                                       */
/*      active: its key while it is under the pointer or in       */
/*             focus, null when it no longer is                   */
/*                                                                */
/******************************************************************/
defineProps({
  card: { type: Object, required: true },
  faded: { type: Boolean, default: false },
});
defineEmits(['active']);
</script>

<template>
  <button
    type="button"
    class="af-topology-node af-topology-card"
    :class="[`af-card-${card.state}`, { 'af-card-faded': faded }]"
    :data-node="card.key"
    @mouseenter="$emit('active', card.key)"
    @mouseleave="$emit('active', null)"
    @focus="$emit('active', card.key)"
    @blur="$emit('active', null)"
  >
    <span class="d-flex align-items-center justify-content-between gap-2">
      <span class="fw-bold text-truncate" :title="card.name">{{ card.name }}</span>
      <AppStatusPill :label="card.pill" :tone="card.tone" class="flex-shrink-0" />
    </span>
    <span class="d-block text-body-secondary text-truncate" :title="card.about">{{ card.about }}</span>
    <span
      class="d-block text-truncate"
      :class="card.state === 'down' ? 'text-danger' : 'text-body-secondary'"
      :title="card.older || card.detail"
      ><span v-if="card.older" class="af-topology-older" role="img" :aria-label="card.older"
        ><FaIcon icon="triangle-exclamation" /></span
      >{{ card.detail }}</span
    >
  </button>
</template>

<style scoped>
.af-topology-card {
  position: relative;
  display: block;
  width: 100%;
  color: inherit;
  text-align: start;
  transition: opacity 0.15s;
}
/* its state : a bit bigger than the lists' pills, as the graph is often zoomed out */
.af-topology-card :deep(.af-pill) {
  font-size: 0.8125rem;
}
/* its border in its state's colour, as its line and its pill */
.af-card-connected {
  border-color: var(--bs-success);
}
.af-card-down {
  border-color: var(--bs-danger);
}
.af-card-pending {
  border-color: var(--af-approve);
}
/* turned off : the grey of its line, darker than a card's own */
.af-card-off {
  border-color: var(--bs-secondary);
}
.af-card-faded {
  opacity: 0.45;
}
.af-topology-card:hover {
  background: var(--bs-tertiary-bg);
}
</style>
