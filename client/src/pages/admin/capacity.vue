<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Connections > Runners, and Builders : whether */
/*  they keep up. A card for each one : the jobs it runs (a       */
/*  builder's : the images it builds) out of its slots, those     */
/*  waiting for one, those that failed in the last 24 hours, and  */
/*  its last hour. Read again every few seconds while the page is */
/*  seen, and at once when a job or a runner changes.             */
/*                                                                */
/*  @props:                                                       */
/*      kind: String - runners or builders (the route's)          */
/*                                                                */
/******************************************************************/
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { BUILDERS_PATH } from '@/config/settings';
import { rememberListRows, listSkeletonRows } from '@/lib/listSkeleton';
import { useLiveEvent } from '@/composables/useLiveEvent';
import { useAppStore } from '@/stores/app';
import { mayOpen } from '@/lib/routePermission';
import { useLiveRead } from '@/composables/useLiveRead';

const props = defineProps({
  // runners or builders
  kind: { type: String, required: true },
});
const { t, locale } = useI18n();
const store = useAppStore();

const {
  authenticated,
  data: capacity,
  load,
} = useLiveRead('/api/v2/system/capacity', {
  failedText: () => t('capacityPage.failedLoad'),
  everyMs: () => 10000,
});
// its grey cards the next time : as many as now
const builders = computed(() => props.kind === 'builders');
const skeleton = computed(() => `capacity-${props.kind}`);
const shown = computed(() => (capacity.value?.runners || []).filter((r) => (r.kind === 'builder') === builders.value));
watch(shown, (list) => capacity.value && rememberListRows(skeleton.value, list.length));
useLiveEvent('runners', () => authenticated.value && load());
useLiveEvent('jobs', () => authenticated.value && load());

// ─── the cards ────────────────────────────────────────────────────────────────

const number = (n) => new Intl.NumberFormat(locale.value).format(n);
/**
 * Where a runner's title leads : its own page, for who may open it.
 *
 * Args:
 *   runner (Object): the runner or the builder.
 *
 * Returns:
 *   string|null: the address.
 */
function pageOf(runner) {
  const options = store.profile?.options;
  const list = builders.value ? BUILDERS_PATH : '/settings/runners';
  return mayOpen(list, options) && (!builders.value || options?.manageBuilders) ? `${list}/${runner.id}` : null;
}

const icon = computed(() => (builders.value ? 'hammer' : 'rocket'));
const cards = computed(() =>
  shown.value.map((r) => {
    const level = r.state === 'down' ? 'error' : r.full ? 'warning' : 'ok';
    const points = r.history.map((h) => ({ at: h.at, value: h.jobs }));
    const slots = r.maxJobs ? number(r.maxJobs) : r.unlimited ? '∞' : null;
    return {
      key: r.id,
      icon: icon.value,
      title: r.name,
      hint: r.description || r.name,
      to: pageOf(r),
      value: slots ? `${number(r.running)} / ${slots}` : number(r.running),
      percent: r.maxJobs ? Math.min(100, (r.running / r.maxJobs) * 100) : null,
      level,
      badge: t(level === 'error' ? 'capacityPage.disconnected' : 'capacityPage.full'),
      detail: t('capacityPage.waiting', { n: number(r.waiting) }),
      detailEnd: t('capacityPage.failed', { n: number(r.failed), total: number(r.ended) }),
      chart: {
        points,
        // the slots' line always in it, and the jobs over it : those that waited
        max: Math.max(1, r.maxJobs || 0, ...points.map((p) => p.value)),
        mark: r.maxJobs || null,
        format: (n) => t('capacityPage.jobs', { n: number(n) }),
      },
    };
  }),
);
// the search : by its name or its description
const filter = ref('');
// from one of the two pages to the other : a search of its own
watch(
  () => props.kind,
  () => (filter.value = ''),
);
const shownCards = computed(() => {
  const q = filter.value.trim().toLowerCase();
  return q ? cards.value.filter((c) => [c.title, c.hint].some((x) => x.toLowerCase().includes(q))) : cards.value;
});
</script>

<template>
  <AppSettingsPage>
    <AppSettings
      v-if="authenticated"
      :icon="icon"
      :title="t(`sidebar.${kind}`)"
      :description="t(`capacityPage.${kind}`)"
      bare
    >
      <template #headerActions>
        <BsSearch v-model="filter" />
      </template>
      <template #actions>
        <AppRefreshButton :action="() => load(true)" :label="t('health.refresh')" />
      </template>
      <AppSkeleton v-if="!capacity" shape="gauges" :count="listSkeletonRows(skeleton)" charts />
      <div v-else-if="!cards.length" class="text-body-secondary fst-italic py-2">
        {{ t(builders ? 'capacityPage.noBuilders' : 'capacityPage.noRunners') }}
      </div>
      <div v-else-if="!shownCards.length" class="text-body-secondary fst-italic py-2">
        {{ t('search.noResults', { query: filter.trim() }) }}
      </div>
      <div v-else class="af-gauge-cards">
        <AppGaugeCard
          v-for="{ key, ...card } in shownCards"
          :key="key"
          v-bind="card"
          :chartTitle="t('capacityPage.history')"
        />
      </div>
    </AppSettings>
  </AppSettingsPage>
</template>
