// The Abort button used to render with `(currentForm.abortable || true)`, which is always true.
// A form with `abortable: false` must hide it from anyone but an admin, while the documented default
// remains shown.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = readFileSync(path.join(here, '..', 'src/pages/form.vue'), 'utf8');
const button = page.match(/<button\s+([^>]*@click="abortJob\(jobId\)"[^>]*)>/s);
const abortIf = button?.[1].match(/\bv-if="([^"]+)"/)?.[1];
const isShown = (currentForm, isAdmin = false) =>
  new Function('formStatus', 'jobId', 'abortTriggered', 'currentForm', 'store', `return Boolean(${abortIf});`)(
    { abort: true },
    1,
    false,
    currentForm,
    { isAdmin },
  );

describe("the form's Abort button", () => {
  it('is hidden when abortable is false', () => {
    expect(abortIf, 'the abort button must keep a v-if condition').toBeTruthy();
    expect(isShown({ abortable: false })).toBe(false);
  });

  it('stays for an admin, who may still stop the job', () => {
    expect(isShown({ abortable: false }, true)).toBe(true);
  });

  it('is shown when abortable is true or omitted', () => {
    expect(isShown({ abortable: true })).toBe(true);
    expect(isShown({})).toBe(true);
  });
});
