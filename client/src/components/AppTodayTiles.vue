<script setup>
/******************************************************************/
/*                                                                */
/*  AppTodayTiles : today's jobs in numbers, a card for each      */
/*  thing followed, in its status's colour. Each opens its tab of */
/*  the Jobs page of the Observability.                           */
/*                                                                */
/*  @props:                                                       */
/*      tiles: Array - { key, label, icon, total, disabled }      */
/*             (useToday) ; disabled : grey, a dash, no link      */
/*      active: String - the one whose tab is open, marked ; none */
/*             outside that page                                  */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { RouterLink, useRoute } from 'vue-router';

const props = defineProps({
  tiles: { type: Array, required: true },
  active: { type: String, default: '' },
});
const route = useRoute();
const { locale } = useI18n();
/**
 * Where a card leads : its tab, of the day picked when on that page.
 *
 * Args:
 *   x (object): the card.
 *
 * Returns:
 *   object: a route location.
 */
const linkOf = (x) => ({
  path: `/observability/jobs/${x.key}`,
  query: props.active ? { day: route.query.day } : {},
});
const number = (n) => new Intl.NumberFormat(locale.value).format(n);
</script>

<template>
  <div class="af-today-tiles">
    <!-- (from one tab to another the address is replaced : back leaves the page ; the day picked stays) -->
    <component
      :is="x.disabled ? 'div' : RouterLink"
      v-for="x in tiles"
      :key="x.key"
      v-bind="x.disabled ? { 'aria-disabled': true } : { to: linkOf(x), replace: !!active }"
      class="card af-today-tile"
      :class="[`af-today-${x.key}`, { active: x.key === active, 'af-today-disabled': x.disabled }]"
    >
      <span class="card-body">
        <span class="fw-bold d-block text-truncate" :title="x.label"
          ><FaIcon :icon="x.icon" class="af-today-icon me-1" />{{ x.label }}</span
        >
        <span class="af-today-number">{{ x.disabled ? '–' : number(x.total) }}</span>
      </span>
    </component>
  </div>
</template>
