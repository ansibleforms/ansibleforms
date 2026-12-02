// A job's page waited for the job's whole output before it drew anything : its title line, its
// buttons, its facts and its workflow graph were grey placeholders as long as a big output took
// to read. Now it asks for the job without its output (GET /api/v2/job/:id?output=0) beside the
// full read : the page draws from that light read, placeholders only where the output comes. The
// page is read as text (no component is mounted in these tests), as the other page tests do.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pageSkeleton } from '@/lib/pageSkeleton';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
const jobs = read('src/pages/jobs.vue');
// the page's script and its template, each looked at on its own
const script = jobs.slice(0, jobs.indexOf('<template>'));
const template = jobs.slice(jobs.indexOf('<template>'));

// ------------------------------------------------------------------
// the reads : the light one beside the full one, the light one only filling an empty page
// ------------------------------------------------------------------
describe("a job's page reads the job light first", () => {
  it('asks for the job without its output', () => {
    expect(script).toMatch(/axios\.get\(`\/api\/v2\/job\/\$\{id\}`, \{ params: \{ output: 0 \} \}\)/);
  });

  it('asks for it when a job opens (none of it shown), not on a live re-read of the job shown', () => {
    const load = script.slice(script.indexOf('async function loadOutput('));
    expect(load).toMatch(/if \(!job\.value\) loadSummary\(id\);/);
    // asked before the full read waits for its answer : both on their way together
    expect(load.indexOf('loadSummary(id)')).toBeLessThan(load.indexOf('await axios.get'));
  });

  it('an answer after the full read, or for a job left meanwhile, is dropped', () => {
    expect(script).toMatch(/String\(jobId\.value\) === String\(id\) && !job\.value\) job\.value = result\.data;/);
  });

  it('the full read keeps its ordering guard, so a late answer never puts back an older one', () => {
    expect(script).toMatch(/const seq = sub \? 0 : \+\+outputSeq;/);
    expect(script).toMatch(/if \(!sub && seq !== outputSeq\) return;/);
  });

  it('a full read that fails after the light one : the page says the job is missing, no endless placeholders', () => {
    expect(script).toMatch(/if \(job\.value && !\('output' in job\.value\)\) job\.value = null;/);
  });

  it('the live refresh re-reads the job in full, quietly', () => {
    const live = script.slice(script.indexOf('async function refreshLive('));
    expect(live.slice(0, live.indexOf('\n}'))).toMatch(/await loadOutput\(jobId\.value\);/);
    expect(live.slice(0, live.indexOf('\n}'))).not.toMatch(/loadSummary/);
  });
});

// ------------------------------------------------------------------
// the placeholders : the whole page before the light read, the output alone after it
// ------------------------------------------------------------------
describe("a job's page placeholders", () => {
  it('before any answer : the facts and the output', () => {
    expect(template).toMatch(
      /<template v-if="isJobPage && !job && !jobMissing">\s*<AppSkeleton shape="facts" :count="6" \/>\s*<AppSkeleton shape="output" :count="14" \/>\s*<\/template>/,
    );
  });

  it('once the light read answered : the output panel alone until the full read brings it', () => {
    expect(script).toMatch(/const outputRead = computed\(\(\) => !!job\.value && 'output' in job\.value\);/);
    expect(template).toMatch(
      /<AppSkeleton v-if="!outputRead" shape="output" :count="14" \/>[\s\S]*?<div v-else ref="outputPanel" class="af-output-panel">/,
    );
  });

  it('the facts, the buttons and the workflow graph are drawn from the light read, not behind the output', () => {
    const facts = template.indexOf('<div v-if="job && isJobPage" class="row af-job-output">');
    const graph = template.indexOf('<AppAwxWorkflow :workflow="job.awx_workflow"');
    const outputSkeleton = template.indexOf('<AppSkeleton v-if="!outputRead"');
    expect(facts).toBeGreaterThan(-1);
    expect(graph).toBeGreaterThan(facts);
    expect(outputSkeleton).toBeGreaterThan(graph);
    // the title line's buttons wait for the job, not for its output
    expect(template).toMatch(
      /<div v-if="isJobPage" class="d-flex justify-content-end align-items-center gap-2">\s*<template v-if="job">/,
    );
  });

  it("the start-up screen's job page : its facts and its output, nothing more", () => {
    const look = pageSkeleton('/jobs/42', { t: (k) => k, locale: 'en' }, {});
    expect(look.frame).toBe('jobs');
    expect(look.parts).toEqual([
      { shape: 'facts', count: 6 },
      { shape: 'output', count: 14 },
    ]);
  });
});
