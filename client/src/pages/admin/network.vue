<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Resources > Network : the HTTP requests the   */
/*  server gets (incoming) and those it makes to the runners, the */
/*  secret stores, the notification channels... (outgoing). Each  */
/*  a card : how many a minute, how many failed, the last hour.   */
/*                                                                */
/******************************************************************/
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { chartTop } from '@/lib/insights';
import { textsMatch } from '@/lib/recordSearch';
import { useLiveRead } from '@/composables/useLiveRead';

const { t, locale } = useI18n();
const {
  authenticated,
  data: network,
  load,
} = useLiveRead('/api/v2/system/network', {
  failedText: () => t('networkPage.failedLoad'),
  everyMs: (read) => (read?.everySeconds || 15) * 1000,
});

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
const perMinute = (n) => t('networkPage.perMinute', { n: number(n) });
/**
 * How long the requests took.
 *
 * Args:
 *   ms (number|null): the average, in milliseconds.
 *
 * Returns:
 *   string: 45 ms, 1.2 s, or an en dash when none ended.
 */
function time(ms) {
  if (ms === null) return '–';
  return ms < 1000
    ? `${number(ms)} ms`
    : `${new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(ms / 1000)} s`;
}

const cards = computed(() =>
  [
    { key: 'incoming', icon: 'arrow-right-to-bracket' },
    { key: 'outgoing', icon: 'arrow-right-from-bracket' },
  ].map(({ key, icon }) => {
    const way = network.value?.[key];
    if (!way) return { key, icon, title: t(`networkPage.${key}`), value: '–', facts: [] };
    const points = way.history.map((h) => ({ at: h.at, value: h.perMinute }));
    return {
      key,
      icon,
      title: t(`networkPage.${key}`),
      value: perMinute(way.perMinute),
      detail: t('networkPage.lastHour', { n: number(way.requests) }),
      detailEnd: t('networkPage.failed', { n: number(way.failed) }),
      chartTitle: t('networkPage.history'),
      chart: { points, max: chartTop(Math.max(0, ...points.map((p) => p.value))), format: perMinute },
      facts: [
        { label: t('networkPage.averageTime'), value: time(way.averageMs) },
        { label: t('networkPage.underWay'), value: number(way.underWay) },
        {
          label: t(key === 'incoming' ? 'networkPage.topPath' : 'networkPage.topHost'),
          value: way.top ? `${way.top.name} (${number(way.top.requests)})` : '–',
        },
      ],
    };
  }),
);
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
    <AppSettings
      v-if="authenticated"
      icon="network-wired"
      :title="t('networkPage.title')"
      :description="t('networkPage.description')"
      bare
    >
      <template #headerActions>
        <BsSearch v-model="filter" />
      </template>
      <template #actions>
        <AppRefreshButton :action="() => load(true)" :label="t('health.refresh')" />
      </template>
      <AppSkeleton v-if="!network" shape="gauges" :count="2" charts facts />
      <div v-else-if="!shownCards.length" class="text-body-secondary fst-italic py-2">
        {{ t('search.noResults', { query: filter.trim() }) }}
      </div>
      <div v-else class="af-gauge-cards">
        <AppGaugeCard v-for="{ key, ...card } in shownCards" :key="key" v-bind="card" />
      </div>
    </AppSettings>
  </AppSettingsPage>
</template>
