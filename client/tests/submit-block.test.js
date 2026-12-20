// disableSubmitWhenInvalid (#1727) : which fields disable Submit, and that the button never flashes
// enabled while a check is read again (lib/submitBlock.js).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { invalidFields, nextBlockers, submitDisabled, wizardBlockers } from '@/lib/submitBlock';
import { forbiddenFormKeys } from '@/config/formFields';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const on = { disableSubmitWhenInvalid: true };

describe('the fields that block', () => {
  const fields = [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }];
  it('are the visible ones that fail, in order', () => {
    const visibility = { a: true, b: false, c: true, d: true };
    const validation = { a: { $invalid: true }, b: { $invalid: true }, c: { $invalid: false }, d: { $invalid: true } };
    expect(invalidFields(fields, visibility, validation).map((f) => f.name)).toEqual(['a', 'd']);
  });
  it('are none without fields or rules', () => {
    expect(invalidFields(undefined, {}, {})).toEqual([]);
    expect(invalidFields(fields, { a: true }, {})).toEqual([]);
  });
});

describe('following the form', () => {
  it('keeps the last answer while a check is evaluated, both ways', () => {
    expect(nextBlockers(null, false, [])).toBe(null);
    expect(nextBlockers(['Node'], false, [])).toEqual(['Node']);
    expect(nextBlockers([], false, ['Node'])).toEqual([]);
    expect(nextBlockers(['Node'], true, [])).toEqual([]);
    expect(nextBlockers([], true, ['Node'])).toEqual(['Node']);
  });
  it('gives the same array for the same fields', () => {
    const before = ['Node'];
    expect(nextBlockers(before, true, ['Node'])).toBe(before);
  });
});

describe('the button', () => {
  it('is disabled only on a form that asks for it', () => {
    expect(submitDisabled({}, ['Node'])).toBe(false);
    expect(submitDisabled({ disableSubmitWhenInvalid: false }, null)).toBe(false);
    expect(submitDisabled(on, ['Node'])).toBe(true);
    expect(submitDisabled(on, [])).toBe(false);
  });
  it('is disabled before the first answer, never enabled too early', () => {
    expect(submitDisabled(on, null)).toBe(true);
  });
  it('of a wizard looks at every step that counts', () => {
    const steps = [{ name: 'one' }, { name: 'two' }];
    expect(wizardBlockers(steps, { one: [], two: ['Node'], three: ['Other'] })).toEqual(['Node']);
    expect(wizardBlockers(steps, { one: [], two: [] })).toEqual([]);
    expect(wizardBlockers(steps, { one: ['Node'] })).toBe(null);
  });
});

describe('the launch', () => {
  it('of a wizard waits for its steps and checks them again', () => {
    const page = read('src/pages/form.vue');
    const action = page.slice(page.indexOf('async function handleWizardSubmitAction('));
    expect(action.indexOf('await wizardStepsValid()')).toBeGreaterThan(action.indexOf("status.value = 'stabilizing'"));
    expect(action.indexOf('await wizardStepsValid()')).toBeLessThan(action.indexOf('wizardSubmit();'));
  });
  it('checks the form again once its values settled', () => {
    const page = read('src/pages/form.vue');
    const submit = page.slice(page.indexOf('async function handleSubmitAction('));
    const waited = submit.indexOf('if (!settled &&');
    expect(submit.indexOf('!mainForm.value.validateForm()')).toBeGreaterThan(waited);
    expect(submit.indexOf('!mainForm.value.validateForm()')).toBeLessThan(submit.indexOf('submitForm({'));
  });
});

it('the setting is not a subform setting', () => {
  expect(forbiddenFormKeys.subform).toContain('disableSubmitWhenInvalid');
});

it('a disabled split button is grey, as every disabled button', () => {
  expect(read('src/components/BsDropdownButton.vue')).toContain(
    "props.disabled ? 'outline-secondary' : props.colorClass",
  );
});
