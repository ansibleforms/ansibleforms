// The live events (lib/liveEvents.js) : a listener told of a change re-reads ; one that says what to
// do when the stream only (re)opened is told that apart, and a change always wins over it.
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/TokenStorage', () => ({ default: { getToken: () => 'x', getAuthentication: () => ({}) } }));

let push;
let stops;
let listen;
const settle = () => vi.advanceTimersByTimeAsync(0);
const changed = (name) => push(`event: changed\ndata: ${JSON.stringify({ name })}\n\n`);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('fetch', async () => {
    const body = new ReadableStream({
      start: (c) => {
        push = (text) => c.enqueue(new TextEncoder().encode(text));
      },
    });
    return { ok: true, status: 200, body };
  });
  stops = [];
  ({ listen } = await import('@/lib/liveEvents'));
});
afterEach(() => {
  stops.forEach((stop) => stop());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the live events', () => {
  test('the stream opening : every listener re-reads, or does what it says for that', async () => {
    const [plain, fn, onOpen] = [vi.fn(), vi.fn(), vi.fn()];
    stops.push(listen('jobs', plain), listen('jobs', fn, onOpen));
    await settle();
    expect(plain).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(fn).not.toHaveBeenCalled();
  });

  test('a change : read, at most once a second, by who listens to its name', async () => {
    const [fn, onOpen, other] = [vi.fn(), vi.fn(), vi.fn()];
    stops.push(
      listen('jobs', fn, onOpen),
      listen('runners', other, () => {}),
    );
    await settle();
    changed('jobs');
    changed('jobs');
    await settle();
    expect(fn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });
});
