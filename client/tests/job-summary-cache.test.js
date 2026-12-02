// A job's light read handed from the start-up screen to the job's page (lib/jobSummaryCache.js) :
// the page takes the read the start-up screen asked for (answered : drawn from its first frame,
// still on its way : waited for), never asks again, and takes it once only.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const get = vi.fn();
vi.mock('axios', () => ({ default: { get: (...args) => get(...args) } }));

const { askJobSummary, answeredJobSummary, readJobSummary, SUMMARY_TTL_MS } = await import('@/lib/jobSummaryCache');

const here = path.dirname(fileURLToPath(import.meta.url));
const jobs = readFileSync(path.join(here, '../src/pages/jobs.vue'), 'utf8');

beforeEach(() => {
  get.mockReset();
  vi.useRealTimers();
});

describe('the light read the start-up screen asks for', () => {
  it('is asked without the output', async () => {
    get.mockResolvedValue({ data: { id: 7 } });
    await askJobSummary(7);
    expect(get).toHaveBeenCalledWith('/api/v2/job/7', { params: { output: 0 } });
    answeredJobSummary(7);
  });

  it('answered : the page takes it at once, and once only', async () => {
    get.mockResolvedValue({ data: { id: 8, status: 'success' } });
    await askJobSummary(8);
    expect(answeredJobSummary(8)).toEqual({ id: 8, status: 'success' });
    expect(answeredJobSummary(8)).toBeNull();
  });

  it('still on its way : the page waits for it, not asking again', async () => {
    let answer;
    get.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    askJobSummary(9);
    expect(answeredJobSummary(9)).toBeNull();
    const read = readJobSummary(9);
    answer({ data: { id: 9 } });
    expect(await read).toEqual({ id: 9 });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('none on hand : the page asks for itself', async () => {
    get.mockResolvedValue({ data: { id: 10 } });
    expect(await readJobSummary(10)).toEqual({ id: 10 });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('too old : asked again', async () => {
    vi.useFakeTimers();
    get.mockResolvedValue({ data: { id: 11 } });
    await askJobSummary(11);
    vi.advanceTimersByTime(SUMMARY_TTL_MS + 1);
    expect(answeredJobSummary(11)).toBeNull();
    await readJobSummary(11);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('failed : forgotten, the page asks for itself', async () => {
    get.mockRejectedValueOnce(new Error('401'));
    await expect(askJobSummary(12)).rejects.toThrow('401');
    get.mockResolvedValue({ data: { id: 12 } });
    expect(await readJobSummary(12)).toEqual({ id: 12 });
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe("the job's page", () => {
  it('starts with the answered read, before its first frame', () => {
    expect(jobs).toMatch(/const job = ref\(route\.params\.id \? answeredJobSummary\(route\.params\.id\) : null\);/);
  });

  it('its own light read goes through the cache', () => {
    const load = jobs.slice(jobs.indexOf('async function loadSummary('));
    expect(load.slice(0, load.indexOf('\n}'))).toMatch(/await readJobSummary\(id\)/);
  });
});
