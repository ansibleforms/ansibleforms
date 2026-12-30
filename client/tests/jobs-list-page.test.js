// The jobs list's page (composables/useJobsList.js) : an older answer never replaces a newer one, and
// the page that holds a job is found even when a job changes while it is looked for.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import axios from 'axios';
import { useJobsList } from '@/composables/useJobsList';

// the reads on their way, each answered by hand
let reads;
const question = ref({});
// a list lives as long as its test : the next one's questions are not its own
let scope;
const make = () => scope.run(() => useJobsList({ query: () => question.value, shown: () => true, onError: () => {} }));
const answer = (i, more) => reads[i].resolve({ data: { total: 64, selectable: 60, offset: 0, records: [], ...more } });

beforeEach(() => {
  reads = [];
  scope = effectScope();
  question.value = {};
  vi.spyOn(axios, 'get').mockImplementation(
    (url, { params }) => new Promise((resolve) => reads.push({ url, params, resolve })),
  );
});
afterEach(() => scope.stop());

describe('the page shown', () => {
  it('is the one that holds the job, also when a change reads the list again meanwhile', async () => {
    const list = make();
    const first = list.read({ find: 30 });
    const live = list.read();
    expect(reads[1].params.find).toBe(30);
    const offset = reads[1].params.limit * 2;
    answer(1, { offset, records: [{ id: 30 }] });
    // the older answer comes last : dropped
    answer(0, { offset: 0, records: [{ id: 64 }] });
    await Promise.all([first, live]);
    expect(list.rows.value).toEqual([{ id: 30 }]);
    expect(list.page.value).toBe(3);
    // found : looked for no more, the page stays
    list.read();
    expect(reads[2].params).toMatchObject({ offset });
    expect(reads[2].params.find).toBeUndefined();
  });

  it('is the first one again when the question changes', async () => {
    const list = make();
    const read = list.read({ find: 30 });
    answer(0, { offset: reads[0].params.limit });
    await read;
    expect(list.page.value).toBe(2);
    question.value = { search: 'deploy' };
    await nextTick();
    expect(reads[1].params).toMatchObject({ search: 'deploy', offset: 0 });
  });
});

describe('a change heard', () => {
  const settled = () => new Promise((resolve) => setTimeout(resolve));

  it('while a read is on its way waits for its answer, then reads once', async () => {
    const list = make();
    const slow = list.read();
    for (let i = 0; i < 3; i++) list.refresh();
    expect(reads).toHaveLength(1);
    answer(0, { records: [{ id: 64 }] });
    await slow;
    // the slow answer is shown, never dropped for the changes that came meanwhile
    expect(list.rows.value).toEqual([{ id: 64 }]);
    expect(reads).toHaveLength(2);
    answer(1, { records: [{ id: 65 }] });
    await settled();
    expect(list.rows.value).toEqual([{ id: 65 }]);
    expect(reads).toHaveLength(2);
    list.refresh();
    expect(reads).toHaveLength(3);
  });

  it('never holds up a new search, which still wins over the read before', async () => {
    const list = make();
    list.read();
    answer(0);
    await settled();
    list.refresh();
    list.refresh();
    question.value = { search: 'deploy' };
    await nextTick();
    expect(reads[2].params.search).toBe('deploy');
    answer(1, { records: [{ id: 1 }] });
    await settled();
    expect(list.rows.value).toEqual([]);
    answer(2, { records: [{ id: 2 }] });
    await settled();
    expect(list.rows.value).toEqual([{ id: 2 }]);
    // the change heard before it : read once more
    expect(reads).toHaveLength(4);
  });
});

describe('Select all', () => {
  it('gives the jobs of the list shown, none when it changed meanwhile', async () => {
    const list = make();
    const same = list.readSelectable();
    answer(0, { records: [{ id: 1 }] });
    expect(await same).toEqual([{ id: 1 }]);
    const older = list.readSelectable();
    question.value = { search: 'deploy' };
    answer(1, { records: [{ id: 1 }] });
    expect(await older).toBe(null);
  });
});
