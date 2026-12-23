<script setup>
/******************************************************************/
/*                                                                */
/*  Settings > Overview > Resources : what the server uses of   */
/*  its processor, memory and disk, each a card - how much, as a  */
/*  number and a bar, and the last minutes of the two that move.  */
/*  Read again as often as the server measures, while the page    */
/*  is seen.                                                      */
/*                                                                */
/******************************************************************/
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { toast } from 'vue-sonner';
import axios from 'axios';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';

const { t, locale } = useI18n();

const authenticated = ref(false);
const resources = ref(null);

// ─── reading ──────────────────────────────────────────────────────────────────

let timer = null;
let gone = false;
// a failure is said once, not at each reading until the server answers again ; Refresh always says it
let failed = false;
/**
 * Reads the resources, and again when the server has measured them next. Nothing is read while the
 * page is in a hidden tab.
 *
 * Args:
 *   fresh (boolean): the server measures again first (Refresh), else its last measure.
 */
async function load(fresh = false) {
  clearTimeout(timer);
  if (!document.hidden) {
    try {
      const res = await axios.get('/api/v2/system/resources', { params: fresh ? { fresh: true } : {} });
      resources.value = res.data.result ?? res.data;
      failed = false;
    } catch (err) {
      if ((fresh || !failed) && !gone) toast.error(Helpers.parseAxiosResponseError(err, t('resourcesPage.failedLoad')));
      failed = true;
    }
  }
  // Refresh during a reading : one next reading, not two
  clearTimeout(timer);
  if (!gone) timer = setTimeout(() => load(), (resources.value?.everySeconds || 5) * 1000);
}
onMounted(async () => {
  authenticated.value = !!(await Profile.load());
  if (authenticated.value && !gone) await load();
});
onBeforeUnmount(() => {
  gone = true;
  clearTimeout(timer);
});

// ─── the cards ────────────────────────────────────────────────────────────────

// from how much used on a card says so : as the Status page's disk check (health.model.js)
const HIGH = 85;
const VERY_HIGH = 95;
const number = (n, digits = 1) => new Intl.NumberFormat(locale.value, { maximumFractionDigits: digits }).format(n);
const size = (bytes) => Helpers.humanFileSize(bytes);
const points = (key) => (resources.value?.history || []).map((s) => ({ at: s.at, value: s[key] }));

const cards = computed(() => {
  const { cpu, memory, disk } = resources.value || {};
  if (!cpu) return [];
  return [
    {
      key: 'cpu',
      icon: 'microchip',
      title: t('resourcesPage.cpu'),
      percent: cpu.usedPercent,
      detail: t('resourcesPage.cores', { n: number(cpu.cores) }),
      points: points('cpu'),
    },
    {
      key: 'memory',
      icon: 'memory',
      title: t('resourcesPage.memory'),
      percent: memory.usedPercent,
      detail: t('resourcesPage.usedOf', { used: size(memory.usedBytes), total: size(memory.totalBytes) }),
      points: points('memory'),
    },
    {
      key: 'disk',
      icon: 'hard-drive',
      title: t('resourcesPage.disk'),
      percent: disk?.usedPercent ?? null,
      detail: disk
        ? t('resourcesPage.usedOf', { used: size(disk.usedBytes), total: size(disk.totalBytes) })
        : t('resourcesPage.unknown'),
      facts: disk && [
        { label: t('resourcesPage.free'), value: size(disk.freeBytes) },
        { label: t('resourcesPage.used'), value: size(disk.usedBytes) },
        { label: t('resourcesPage.folder'), value: disk.path, mono: true },
      ],
    },
  ].map((card) => ({
    ...card,
    level: card.percent >= VERY_HIGH ? 'error' : card.percent >= HIGH ? 'warning' : 'ok',
  }));
});
// the search : a card stays when its title, its numbers or its facts have the text typed
const filter = ref('');
const shownCards = computed(() => {
  const q = filter.value.trim().toLowerCase();
  if (!q) return cards.value;
  return cards.value.filter((card) =>
    [card.title, card.detail, ...(card.facts || []).flatMap((f) => [f.label, f.value])].some((x) =>
      x.toLowerCase().includes(q),
    ),
  );
});
// how long the server's samples go back, once it has them all
const MINUTES = 10;
</script>

<template>
  <AppSettingsPage>
    <AppSettings
      v-if="authenticated"
      icon="gauge-high"
      :title="t('resourcesPage.title')"
      :description="t('resourcesPage.description')"
      bare
    >
      <!-- the search and Refresh, as on the Status page -->
      <template #headerActions>
        <BsSearch v-model="filter" />
      </template>
      <template #actions>
        <AppRefreshButton :action="() => load(true)" :label="t('health.refresh')" />
      </template>
      <AppSkeleton v-if="!resources" shape="gauges" :count="3" />
      <div v-else-if="!shownCards.length" class="text-body-secondary fst-italic py-2">
        {{ t('search.noResults', { query: filter.trim() }) }}
      </div>
      <div v-else class="af-resources af-gauge-cards">
        <div v-for="card in shownCards" :key="card.key" class="card">
          <div class="card-body">
            <div class="d-flex align-items-center justify-content-between mb-2">
              <span class="fw-bold"><FaIcon :icon="card.icon" class="me-2" />{{ card.title }}</span>
              <!-- not by the bar's colour alone -->
              <span
                v-if="card.level !== 'ok'"
                class="badge"
                :class="card.level === 'error' ? 'text-bg-danger' : 'text-bg-warning'"
                ><FaIcon icon="triangle-exclamation" class="me-1" />{{
                  t(card.level === 'error' ? 'resourcesPage.veryHigh' : 'resourcesPage.high')
                }}</span
              >
            </div>
            <div class="af-resource-value">{{ card.percent === null ? '-' : number(card.percent, 0) + ' %' }}</div>
            <div
              class="af-resource-bar"
              role="meter"
              :aria-label="card.title"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-valuenow="card.percent ?? 0"
            >
              <div :class="`af-resource-${card.level}`" :style="{ width: (card.percent ?? 0) + '%' }"></div>
            </div>
            <div class="text-body-secondary mt-2">{{ card.detail }}</div>
            <template v-if="card.points">
              <div class="small text-body-secondary mt-4 mb-3">
                {{ t('resourcesPage.lastMinutes', { n: MINUTES }) }}
              </div>
              <AppUsageChart :points="card.points" :minutes="MINUTES" :label="card.title" />
            </template>
            <dl v-else-if="card.facts" class="af-resource-facts mt-4 mb-0">
              <template v-for="fact in card.facts" :key="fact.label">
                <dt>{{ fact.label }}</dt>
                <!-- one line : a path longer than the card ends in an ellipsis, whole in its tooltip -->
                <dd class="text-truncate" :class="{ 'font-monospace small': fact.mono }" :title="fact.value">
                  {{ fact.value }}
                </dd>
              </template>
            </dl>
          </div>
        </div>
      </div>
    </AppSettings>
  </AppSettingsPage>
</template>

<style scoped>
.af-resources {
  --af-usage: #257de0;
}
[data-bs-theme='dark'] .af-resources {
  --af-usage: #338ced;
}
.af-resource-value {
  font-size: 2.5rem;
  font-weight: 600;
  line-height: 1.2;
}
.af-resource-bar {
  height: 0.625rem;
  margin-top: 0.5rem;
  border-radius: 0.3125rem;
  background: var(--bs-secondary-bg);
  overflow: hidden;
}
.af-resource-bar > div {
  height: 100%;
  border-radius: 0.3125rem;
  transition: width 0.4s ease;
}
.af-resource-ok {
  background: var(--af-usage);
}
/* the Status page's (admin/status.vue) : solid, read on a white and on a dark card */
.af-resource-warning {
  background: #b37700;
}
.af-resource-error {
  background: #dc3545;
}
.af-resource-facts dt {
  font-weight: 700;
}
.af-resource-facts dd {
  /* a line of the page's, whatever its font */
  min-height: 1.5rem;
  margin-bottom: 1rem;
}
.af-resource-facts dd:last-child {
  margin-bottom: 0;
}
</style>
