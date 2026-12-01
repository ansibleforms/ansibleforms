import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
import { jobsPath, statusFromSlug, JOBS_STATUS_SLUGS } from '../src/lib/jobsPath.js';

describe('jobsPath', () => {
  it('names a status in the address as a page', () => {
    expect(jobsPath(null)).toBe('/jobs/all');
    expect(jobsPath('running')).toBe('/jobs/running');
    expect(jobsPath('approve')).toBe('/jobs/approval');
    expect(jobsPath('paused')).toBe('/jobs/paused');
    expect(jobsPath('nonsense')).toBe('/jobs/all');
  });

  it('reads the status back from the address', () => {
    expect(statusFromSlug('approval')).toBe('approve');
    expect(statusFromSlug('failed')).toBe('failed');
    expect(statusFromSlug('73')).toBe(null);
    expect(statusFromSlug(undefined)).toBe(null);
  });

  it('has a name for every status, none a number', () => {
    expect(JOBS_STATUS_SLUGS).toEqual([
      'running',
      'approval',
      'paused',
      'succeeded',
      'attention',
      'failed',
      'aborted',
      'rejected',
      'abandoned',
    ]);
    for (const slug of JOBS_STATUS_SLUGS) expect(jobsPath(statusFromSlug(slug))).toBe(`/jobs/${slug}`);
  });

  it("has an address for every status of the jobs menu, so the header's Jobs (/jobs/all) leaves it", () => {
    const menu = readFileSync(path.join(here, '..', 'src/components/AppJobsSidebar.vue'), 'utf8');
    const statuses = [...menu.matchAll(/\{ status: '(\w+)'/g)].map((m) => m[1]);
    expect(statuses.length).toBeGreaterThan(5);
    for (const status of statuses) expect(jobsPath(status), status).not.toBe('/jobs/all');
  });
});
