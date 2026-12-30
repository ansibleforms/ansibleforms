// The pages of Observability follow the clock their times are shown on (the profile's), not the browser's ;
// and one opened, or left, in a hidden tab has its data when it is seen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import axios from 'axios';
import { useAppStore } from '@/stores/app';
import { useInsight } from '@/composables/useInsight';
import { useLiveRead } from '@/composables/useLiveRead';
import { usePeriod } from '@/composables/usePeriod';
import { useToday } from '@/composables/useToday';
import { dayName } from '@/lib/period';

const route = reactive({ path: '/observability/x', query: {} });
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ replace: ({ query }) => (route.query = query) }),
}));
vi.mock('vue-i18n', async (original) => ({
  ...(await original()),
  useI18n: () => ({ t: (key) => key, locale: { value: 'en' } }),
}));
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('axios', () => ({ default: { get: vi.fn() } }));
vi.mock('@/lib/Profile', () => ({ default: { load: async () => ({ username: 'ann' }) } }));
vi.mock('@/lib/routePermission', () => ({ mayOpen: () => true }));
vi.mock('@/composables/useLiveEvent', () => ({ useLiveEvent: () => {} }));

let app;
let hidden = false;
const see = (seen) => {
  hidden = !seen;
  document.dispatchEvent(new Event('visibilitychange'));
};
/**
 * Runs a composable in a mounted component.
 *
 * Args:
 *   use (Function): () => what it returns.
 *
 * Returns:
 *   any: that.
 */
function run(use) {
  let out;
  app = createApp(defineComponent({ setup: () => ((out = use()), () => h('i')) }));
  app.mount(document.createElement('div'));
  return out;
}
const settle = () => vi.advanceTimersByTimeAsync(0);
const askedFor = (url) => axios.get.mock.calls.filter(([to]) => to === url).map(([, more]) => more.params);

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  // half past midnight in Madrid, still the 29th for UTC
  vi.setSystemTime(new Date('2026-12-29T23:30:00Z'));
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  hidden = false;
  route.query = {};
  axios.get.mockReset();
  axios.get.mockResolvedValue({ data: { today: {}, jobs: {}, records: [] } });
});
afterEach(() => {
  app?.unmount();
  app = null;
  delete document.hidden;
  vi.useRealTimers();
});

describe('today is the profile clock its day', () => {
  it.each([
    ['UTC', '2026-12-29'],
    ['Europe/Madrid', '2026-12-30'],
    ['America/New_York', '2026-12-29'],
    ['Asia/Tokyo', '2026-12-30'],
  ])('%s', (zone, day) => {
    useAppStore().timezone = zone;
    const { period } = run(() => usePeriod('jobs'));
    expect(dayName(period.value.from)).toBe(day);
  });

  it('a page with a clock of its own keeps it (the server log)', () => {
    const { period } = run(() => usePeriod('log', () => 'Asia/Tokyo'));
    expect(dayName(period.value.from)).toBe('2026-12-30');
  });
});

describe('an insight', () => {
  const url = '/insight';
  it('asks for the moments of the profile clock its days, and places what it reads in them', async () => {
    useAppStore().timezone = 'Europe/Madrid';
    const insight = run(() => useInsight(url, () => 'failed'));
    await settle();
    expect(askedFor(url)[0].from).toBe('2026-12-29T23:00:00.000Z');
    // its first hour, picked : 00:00 to 01:00 in Madrid
    insight.day.value = insight.period.value.from;
    expect(insight.inDay('2026-12-29T23:30:00.000Z')).toBe(true);
    expect(insight.inDay('2026-12-29T22:30:00.000Z')).toBe(false);
    expect(insight.inDay('2026-12-30T00:30:00.000Z')).toBe(false);
  });

  it('reads again when the clock changes, the days being other moments', async () => {
    const store = useAppStore();
    store.timezone = 'UTC';
    run(() => useInsight(url, () => 'failed'));
    await settle();
    store.timezone = 'America/New_York';
    await settle();
    expect(askedFor(url).map(({ from }) => from)).toEqual(['2026-12-29T00:00:00.000Z', '2026-12-29T05:00:00.000Z']);
  });

  it('with times of its own (the server log) leaves them as they are', async () => {
    const insight = run(() => useInsight(url, () => 'failed', { zone: () => 'UTC', written: (at) => dayName(at) }));
    await settle();
    expect(askedFor(url)[0].from).toBe('2026-12-29');
    insight.day.value = insight.period.value.from;
    expect(insight.inDay('2026-12-29T00:00')).toBe(true);
    expect(insight.inDay('2026-12-29T01:00')).toBe(false);
  });

  it('the day the clocks change is a day of 25 hours', async () => {
    vi.setSystemTime(new Date('2026-10-25T12:00:00Z'));
    useAppStore().timezone = 'Europe/Madrid';
    route.query = { period: 'month' };
    const { day, dayRange, asAsked } = run(() => useInsight(url, () => 'failed'));
    await settle();
    day.value = new Date(2026, 9, 25);
    expect(asAsked(dayRange.value.from)).toBe('2026-10-24T22:00:00.000Z');
    expect(asAsked(dayRange.value.to)).toBe('2026-10-25T23:00:00.000Z');
  });
});

describe('a hidden tab', () => {
  const summary = '/api/v2/system/summary';
  const today = () => run(() => useToday({ failedText: () => 'failed', period: usePeriod('jobs').period }));

  it('opened in one, the Summary is read at once, a period that is over too', async () => {
    hidden = true;
    route.query = { period: 'last-week' };
    const { summary: read } = today();
    await settle();
    expect(read.value).not.toBeNull();
    expect(askedFor(summary)[0]).toEqual({ since: '2026-12-21T00:00:00.000Z', until: '2026-12-28T00:00:00.000Z' });
  });

  it('a week that ended meanwhile is read when it is seen, and nothing before', async () => {
    vi.setSystemTime(new Date('2026-12-27T23:59:00Z'));
    route.query = { period: 'last-week' };
    today();
    await settle();
    see(false);
    await vi.advanceTimersByTimeAsync(5 * 60000);
    expect(askedFor(summary)).toHaveLength(1);
    see(true);
    await settle();
    expect(askedFor(summary).map(({ since }) => since)).toEqual([
      '2026-12-14T00:00:00.000Z',
      '2026-12-21T00:00:00.000Z',
    ]);
  });

  it('a dashboard opened in one is read at once, then when it is seen again', async () => {
    hidden = true;
    const { data } = run(() => useLiveRead('/live', { failedText: () => 'failed', everyMs: () => 60000 }));
    await settle();
    expect(data.value).not.toBeNull();
    await vi.advanceTimersByTimeAsync(3 * 60000);
    expect(askedFor('/live')).toHaveLength(1);
    see(true);
    await settle();
    expect(askedFor('/live')).toHaveLength(2);
  });

  it('listens no more once the page is left', async () => {
    const on = vi.spyOn(document, 'addEventListener');
    const off = vi.spyOn(document, 'removeEventListener');
    const of = (spy) => spy.mock.calls.filter(([name]) => name === 'visibilitychange').map(([, fn]) => fn);
    today();
    run(() => useLiveRead('/live', { failedText: () => 'failed' })) && (await settle());
    app.unmount();
    app = null;
    await nextTick();
    expect(of(on).length).toBe(3);
    expect(of(off)).toContain(of(on)[2]);
    vi.restoreAllMocks();
  });
});
