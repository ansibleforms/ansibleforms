// A traced job's page shows its trace's id (OpenTelemetry) with a button that copies it ; a job
// without a trace has no such fact.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = readFileSync(path.join(here, '../src/components/AppJobFacts.vue'), 'utf8');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];

describe("a job's trace", () => {
  it('is shown only when the job has one, with a button that copies its id', () => {
    expect(page).toMatch(
      /v-if="job\.trace_id" class="af-job-fact"[\s\S]*?t\('jobs\.trace'\)[\s\S]*?@click\.prevent="copyTrace"/,
    );
    expect(page).toMatch(/copyToClipboard\(props\.job\.trace_id\)/);
  });

  it('is named in every language', async () => {
    for (const l of LANGS) {
      const { default: m } = await import(`../src/locales/${l}.js`);
      for (const k of ['trace', 'copyTrace']) expect(m.jobs[k], `${l} ${k}`).toBeTruthy();
    }
  });
});
