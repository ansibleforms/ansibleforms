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
const cache = read('src/lib/jobSummaryCache.js');
const facts = read('src/components/AppJobFacts.vue');
const loading = read('src/components/AppLoadingScreen.vue');
const skeletonPage = read('src/components/AppPageSkeleton.vue');

// ------------------------------------------------------------------
// the reads : the light one beside the full one, the light one only filling an empty page
// ------------------------------------------------------------------
describe("a job's page reads the job light first", () => {
  it('asks for the job without its output (lib/jobSummaryCache.js)', () => {
    expect(cache).toMatch(/axios\.get\(`\/api\/v2\/job\/\$\{id\}`, \{ params: \{ output: 0 \} \}\)/);
    expect(script).toMatch(/const data = await readJobSummary\(id\);/);
  });

  it('asks for it when a job opens (none of it shown), not on a live re-read of the job shown', () => {
    const load = script.slice(script.indexOf('async function loadOutput('));
    expect(load).toMatch(/if \(!job\.value\) loadSummary\(id\);/);
    // asked before the full read waits for its answer : both on their way together
    expect(load.indexOf('loadSummary(id)')).toBeLessThan(load.indexOf('await axios.get'));
  });

  it('an answer after the full read, or for a job left meanwhile, is dropped', () => {
    expect(script).toMatch(/if \(data && String\(jobId\.value\) === String\(id\) && !job\.value\) job\.value = data;/);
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

  it("the start-up screen's job page : its facts and its output until the job is read, bare as the page", () => {
    const look = pageSkeleton('/jobs/42', { t: (k) => k, locale: 'en' }, {});
    expect(look.frame).toBe('jobs');
    expect(look.job).toBe('42');
    expect(look.bare).toBe(true);
    expect(look.description).toBe('jobs.description.job');
    expect(look.parts).toEqual([
      { shape: 'facts', count: 6 },
      { shape: 'output', count: 14 },
    ]);
  });

  it("a workflow job's graph not known yet : its placeholder in its place until the full read", () => {
    expect(template).toMatch(
      /<AppSkeleton\s+v-else-if="!outputRead && hasGraph\(job\)"\s+shape="graph"[\s\S]*?:height="workflowViewportHeight\(job\.awx_workflow, windowHeight\)"/,
    );
  });
});

// ------------------------------------------------------------------
// the facts : one component, the job's page and the start-up screen draw it
// ------------------------------------------------------------------
describe("a job's facts (AppJobFacts)", () => {
  it('the job page draws them with the component, none of the facts its own', () => {
    expect(template).toMatch(/<AppJobFacts v-model:collapsed="summaryCollapsed" :job="job" @open="getJob" \/>/);
    expect(template).not.toMatch(/class="af-job-facts"/);
    expect(script).not.toMatch(/const jobHosts = /);
  });

  it('the start-up screen draws the same component', () => {
    expect(loading).toMatch(/<AppJobFacts :job="job" \/>/);
  });

  it('the component takes the job and keeps the collapse as a model', () => {
    expect(facts).toMatch(/job: \{ type: Object, required: true \}/);
    expect(facts).toMatch(/defineModel\('collapsed'/);
    expect(facts).toMatch(/class="af-job-facts"/);
  });
});

// ------------------------------------------------------------------
// the start-up screen : the job read at once, its facts drawn, no facts placeholder after
// ------------------------------------------------------------------
describe("the start-up screen's job page", () => {
  const setup = loading.slice(0, loading.indexOf('<template>'));
  const markup = loading.slice(loading.indexOf('<template>'));

  it('reads the job without its output right away, with a session of its own', () => {
    expect(setup).toMatch(
      /if \(look\?\.job && TokenStorage\.isAuthenticated\(\) && !ssoReturning\) \{\s*askJobSummary\(look\.job\)/,
    );
    // a failed read keeps the placeholders
    expect(setup).toMatch(/\.catch\(\(\) => \{/);
  });

  it('once read : its facts, the graph placeholder for a workflow, then the output placeholder', () => {
    const read = markup.slice(markup.indexOf('<template v-if="job" #default>'));
    expect(read.indexOf('<AppJobFacts')).toBeGreaterThan(-1);
    expect(read).toMatch(/<AppSkeleton v-if="graphShown" shape="graph"[^>]*:height="graphHeight"/);
    expect(read.indexOf('shape="graph"')).toBeGreaterThan(read.indexOf('<AppJobFacts'));
    expect(read.indexOf('shape="output"')).toBeGreaterThan(read.indexOf('shape="graph"'));
    // no facts placeholder once the job is read
    expect(read.slice(0, read.indexOf('</template>'))).not.toMatch(/shape="facts"/);
  });

  it("the page's placeholders replaced by the content the caller has (AppPageSkeleton's slot)", () => {
    expect(skeletonPage).toMatch(
      /<slot v-if="\$slots\.default"><\/slot>\s*<template v-else>\s*<template v-for="\(part, i\) in look\.parts"/,
    );
  });
});
