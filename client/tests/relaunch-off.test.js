// The jobs of a form that does not let them be relaunched (relaunchable: false from the server) :
// Relaunch is shown disabled, why said on hover, on the job page and in the jobs list's menu.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];

describe('Relaunch on a job whose form turns it off', () => {
  it('the job page shows it disabled, why on its wrapper', () => {
    const actions = read('src/components/AppJobActions.vue');
    expect(actions).toMatch(
      /<span v-if="props\.job\.relaunchable === false" class="d-inline-block" :title="relaunchOffHint">\s*<BsButton icon="redo" cssClass="text-nowrap" disabled>/,
    );
    expect(actions).toMatch(/<BsDropdownButton\s+v-else-if="props\.relaunchMenu\.length"/);
  });

  it("the list's menu shows it disabled and does not open the dialog", () => {
    const page = read('src/pages/jobs.vue');
    expect(page).toMatch(/t\(j\.relaunch_off === 'gone' \? 'jobs\.relaunchNoForm' : 'jobs\.relaunchOff'\)/);
    expect(page).toMatch(/:class="\{ 'disabled text-muted': j\.relaunchable === false \}"/);
    expect(page).toMatch(/if \(j\.relaunchable !== false\) \{\s*tempJobId = j\.id;/);
  });

  it('says why in every language, a sentence on one line', async () => {
    for (const l of LANGS) {
      const { default: m } = await import(`../src/locales/${l}.js`);
      for (const hint of [m.jobs.relaunchOff, m.jobs.relaunchNoForm]) {
        expect(hint, l).toMatch(/[.。]$/);
        expect(hint.length, l).toBeLessThanOrEqual(90);
      }
    }
  });
});
