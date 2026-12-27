<script setup>
/******************************************************************/
/*                                                                */
/*  AppUsageBoard : a page of what the server uses of one thing   */
/*  (Compute, Memory), a card for each of its parts : how much,   */
/*  the last minutes, their average and highest. Read again as    */
/*  often as the server measures.                                 */
/*                                                                */
/*  @props:                                                       */
/*      icon, title, description: String - the page's             */
/*      parts: Function - (resources) => the cards : { key (of    */
/*             the samples), icon, title, detail, fact ({ label,  */
/*             value }) }                                         */
/*                                                                */
/******************************************************************/
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { textsMatch } from '@/lib/recordSearch';
import { usageLevel, usageOver } from '@/lib/usage';
import { useLiveRead } from '@/composables/useLiveRead';

const props = defineProps({
  icon: { type: String, required: true },
  title: { type: String, required: true },
  description: { type: String, required: true },
  parts: { type: Function, required: true },
});
const { t, locale } = useI18n();
const {
  authenticated,
  data: resources,
  load,
} = useLiveRead('/api/v2/system/resources', {
  failedText: () => t('resourcesPage.failedLoad'),
  everyMs: (read) => (read?.everySeconds || 5) * 1000,
});

const percent = (n) =>
  n === null ? '–' : `${new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(n)} %`;
const cards = computed(() => {
  if (!resources.value) return [];
  return props.parts(resources.value).map(({ key, fact, ...card }) => {
    const points = resources.value.history.map((s) => ({ at: s.at, value: s[key] }));
    const now = points.at(-1)?.value ?? null;
    const { average, highest } = usageOver(points.map((p) => p.value));
    const level = usageLevel(now);
    return {
      key,
      ...card,
      value: percent(now),
      percent: now,
      level,
      badge: t(level === 'error' ? 'resourcesPage.veryHigh' : 'resourcesPage.high'),
      chartTitle: t('resourcesPage.history'),
      chart: { points },
      facts: [
        { label: t('usagePage.average'), value: percent(average) },
        { label: t('usagePage.highest'), value: percent(highest) },
        fact,
      ],
    };
  });
});
// the search : a card stays when its title or one of its facts has the text typed
const filter = ref('');
const shownCards = computed(() => {
  const q = filter.value.trim();
  return q
    ? cards.value.filter((card) => textsMatch(q, [card.title, ...card.facts.flatMap((f) => [f.label, f.value])]))
    : cards.value;
});
</script>

<template>
  <AppSettingsPage>
    <AppSettings v-if="authenticated" :icon="icon" :title="title" :description="description" bare>
      <template #headerActions>
        <BsSearch v-model="filter" />
      </template>
      <template #actions>
        <AppRefreshButton :action="() => load(true)" :label="t('health.refresh')" />
      </template>
      <AppSkeleton v-if="!resources" shape="gauges" :count="3" charts facts />
      <div v-else-if="!shownCards.length" class="text-body-secondary fst-italic py-2">
        {{ t('search.noResults', { query: filter.trim() }) }}
      </div>
      <div v-else class="af-gauge-cards">
        <AppGaugeCard v-for="{ key, ...card } in shownCards" :key="key" v-bind="card" />
      </div>
    </AppSettings>
  </AppSettingsPage>
</template>
