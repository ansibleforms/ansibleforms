// Pause and resume of a job (7.10.0) : Pause between Running and Abort on the job and form pages,
// only for a workflow job or a playbook on an AnsibleForms runner while it runs ; Resume and Abort
// on a paused one ; Jobs > Present > Paused, with Resume and Abort per row and on the ticked ones.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canPauseType, pauseOffered, pauseLabelKey } from '../src/lib/jobPause';

const read = (f) => readFileSync(join(import.meta.dirname, '..', f), 'utf8');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];

describe('which jobs can pause', () => {
  it('a workflow job of its own and a playbook on an RTE ; the template runners and a multistep never', () => {
    expect(canPauseType({ job_type: 'workflow', parent_id: null })).toBe(true);
    expect(canPauseType({ job_type: 'workflow', parent_id: 12 })).toBe(false);
    expect(canPauseType({ job_type: 'ansible', runner_kind: 'rte' })).toBe(true);
    for (const kind of ['awx', 'aap', 'ascender', 'semaphore', 'rundeck', 'jenkins']) {
      expect(canPauseType({ job_type: 'awx', runner_kind: kind })).toBe(false);
    }
    expect(canPauseType({ job_type: 'multistep' })).toBe(false);
  });

  it('Pause shows while it runs, until a pause or an abort is asked', () => {
    const wf = { job_type: 'workflow', status: 'running' };
    expect(pauseOffered(wf)).toBe(true);
    expect(pauseOffered({ ...wf, pause_requested: 1 })).toBe(false);
    expect(pauseOffered({ ...wf, abort_requested: 1 })).toBe(false);
    expect(pauseOffered({ ...wf, status: 'paused' })).toBe(false);
  });

  it('says after what it pauses : the step of a workflow, the task of a playbook', () => {
    expect(pauseLabelKey({ job_type: 'workflow' })).toBe('form.pauseAfterStep');
    expect(pauseLabelKey({ job_type: 'ansible' })).toBe('form.pauseAfterTask');
  });
});

describe('the buttons', () => {
  it('Pause sits between Running and Abort on the job page and the form page', () => {
    for (const file of ['src/pages/jobs.vue', 'src/pages/form.vue']) {
      const page = read(file);
      const running = page.indexOf("t('form.running')");
      const pause = page.indexOf('t(pauseLabelKey(job))');
      const resume = page.indexOf("t('form.resume')");
      const abort = page.indexOf("t('form.abort')", pause);
      expect(running, file).toBeGreaterThan(-1);
      expect(pause, file).toBeGreaterThan(running);
      expect(resume, file).toBeGreaterThan(pause);
      expect(abort, file).toBeGreaterThan(resume);
    }
  });

  it('the Paused list : Present has it, its rows and its ticked jobs resume and abort', () => {
    expect(read('src/components/AppJobsSidebar.vue')).toMatch(/status: 'paused', icon: 'pause'/);
    const page = read('src/pages/jobs.vue');
    expect(page).toContain('@click="actOnSelected(\'resume\')"');
    expect(page).toContain("t('jobs.resumeSelected', { count: selectedPaused.length })");
    expect(page).toContain("t('jobs.abortSelected', { count: selectedAbortable.length })");
    expect(page).toMatch(/v-if="j\.status == 'paused' && canManage\(j\)"/);
  });
});

describe('the texts', () => {
  it('every language has them, each on one line', async () => {
    for (const lang of LANGS) {
      const m = (await import(`../src/locales/${lang}.js`)).default;
      const texts = [
        m.form.pauseAfterStep,
        m.form.pauseAfterTask,
        m.form.pauseRequested,
        m.form.paused,
        m.form.resume,
        m.jobs.menu.paused,
        m.jobs.description.paused,
        m.jobs.resume,
        m.jobs.resumeJob,
        m.jobs.resumeSelected,
        m.jobs.abortSelected,
      ];
      for (const text of texts) {
        expect(text, lang).toBeTruthy();
        expect(text.length, `${lang}: ${text}`).toBeLessThanOrEqual(90);
      }
    }
  });
});
