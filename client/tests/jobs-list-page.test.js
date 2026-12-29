// The jobs list's page (composables/useJobsList.js) : an older answer never replaces a newer one, and
// the page that holds a job is found even when a job changes while it is looked for.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { nextTick, ref } from 'vue';
import axios from 'axios';
import { useJobsList } from '@/composables/useJobsList';

// the reads on their way, each answered by hand
let reads;
const question = ref({});
const make = () => useJobsList({ query: () => question.value, shown: () => true, onError: () => {} });
const answer = (i, more) => reads[i].resolve({ data: { total: 64, selectable: 60, offset: 0, records: [], ...more } });

beforeEach(() => {
  reads = [];
  question.value = {};
  vi.spyOn(axios, 'get').mockImplementation(
    (url, { params }) => new Promise((resolve) => reads.push({ url, params, resolve })),
  );
});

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
