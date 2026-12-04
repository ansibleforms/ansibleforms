// A running workflow node's time counts up every second (#1530) : the short durations the node's
// status line shows, the clock that ticks only while something runs and stops with its component,
// and the graph using both.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { formatDuration } from '@/lib/jobTime';
import { useClock } from '@/composables/useClock';

const here = path.dirname(fileURLToPath(import.meta.url));

// ─── the durations ───────────────────────────────────────────────────────────
describe('formatDuration, short', () => {
  it('has no leading zeros, and no seconds from an hour on', () => {
    expect(formatDuration(0, { short: true })).toBe('0s');
    expect(formatDuration(42, { short: true })).toBe('42s');
    expect(formatDuration(72, { short: true })).toBe('1m 12s');
    expect(formatDuration(125, { short: true })).toBe('2m 5s');
    expect(formatDuration(3780, { short: true })).toBe('1h 3m');
    expect(formatDuration(3600 * 26 + 59, { short: true })).toBe('26h 0m');
  });

  it('leaves the tables as they were', () => {
    expect(formatDuration(125)).toBe('2m 05s');
    expect(formatDuration(3725)).toBe('1h 02m 05s');
    expect(formatDuration(null, { short: true })).toBe('–');
  });
});

// ─── the clock ───────────────────────────────────────────────────────────────
/**
 * Mounts a component that shows the clock's time, while `running` says something runs.
 *
 * Args:
 *   running (Ref<boolean>): whether something runs.
 *
 * Returns:
 *   object: { el (what it renders into), app (to unmount it) }.
 */
function mountClock(running) {
  const el = document.createElement('div');
  const app = createApp(
    defineComponent({
      setup() {
        const now = useClock(() => running.value);
        return () => h('span', String(now.value));
      },
    }),
  );
  app.mount(el);
  return { el, app };
}

describe('useClock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('ticks every second while something runs, and the render follows it', async () => {
    const running = ref(true);
    const { el, app } = mountClock(running);
    const start = Number(el.textContent);
    vi.advanceTimersByTime(3000);
    await nextTick();
    expect(Number(el.textContent) - start).toBe(3000);
    app.unmount();
  });

  it('stands still while nothing runs, no timer left', async () => {
    const running = ref(true);
    const { el, app } = mountClock(running);
    running.value = false;
    await nextTick();
    expect(vi.getTimerCount()).toBe(0);
    const still = el.textContent;
    vi.advanceTimersByTime(5000);
    await nextTick();
    expect(el.textContent).toBe(still);
    app.unmount();
  });

  it('runs again from now, not from when it stood still', async () => {
    const running = ref(false);
    const { el, app } = mountClock(running);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60000);
    running.value = true;
    await nextTick();
    expect(Number(el.textContent)).toBe(Date.now());
    expect(vi.getTimerCount()).toBe(1);
    app.unmount();
  });

  it('stops when its component goes', () => {
    const { app } = mountClock(ref(true));
    expect(vi.getTimerCount()).toBe(1);
    app.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// ─── the graph ───────────────────────────────────────────────────────────────
describe('the workflow graph', () => {
  const source = readFileSync(path.join(here, '../src/components/AppAwxWorkflow.vue'), 'utf8');

  it('counts a running node with a start up on the clock, the others show their time, short', () => {
    expect(source).toMatch(/const now = useClock\(\(\) => \(props\.workflow\?\.nodes \|\| \[\]\)\.some\(counting\)\)/);
    expect(source).toMatch(/now\.value - Date\.parse\(n\.started\)/);
    expect(source).toMatch(/formatDuration\(seconds, \{ short: true \}\)/);
  });

  it('shows the same status line on the node and on its hover card', () => {
    expect(source).toMatch(/\{\{ statusLine\(n\) \}\}/);
    expect(source).toMatch(/\{\{ statusLine\(card\) \}\}/);
  });
});
