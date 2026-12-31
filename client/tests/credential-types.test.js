// The Designer's credential types (components/AppCredentialTypes.vue, lib/credentialTypeEdit.js) : a
// definition as the Visual tab's fields and back without losing anything, the file holding it written
// entry by entry, an import, the Preview ; and a custom credential made from one
// (components/AppCredentialInputs.vue, config/settings.js)
import { describe, test, expect } from 'vitest';
import {
  draftOf,
  typeOf,
  typeListIn,
  typeEntryLine,
  withTypeFields,
  typesFromYaml,
  jobPreview,
  inputTypeOf,
  inputValueOf,
} from '@/lib/credentialTypeEdit';
import { credentialTypeOptions, isChosen } from '@/lib/credentialTypeOptions';
import getSettings from '@/config/settings';

const TYPE = {
  name: 'ServiceNow',
  description: 'The ticket system',
  inputs: {
    fields: [
      { id: 'host', label: 'Instance', type: 'string', help_text: 'Its name' },
      { id: 'token', label: 'Token', type: 'string', secret: true },
      { id: 'key', type: 'string', secret: true, multiline: true },
      { id: 'region', type: 'string', choices: ['eu', 'us'], default: 'eu' },
      { id: 'verify', type: 'boolean', default: true },
    ],
    required: ['host', 'token'],
  },
  injectors: {
    extra_vars: { snow_url: 'https://{{ host }}/api', snow: { verify: '{{ verify }}', port: 443 } },
    env: { SN_TOKEN: '{{ token }}' },
    file: { 'template.key': '{{ key }}\n' },
  },
};
const FILE = [
  '---',
  '# the types of the network team',
  'controller_credential_types:',
  '  - name: Other # kept',
  '    inputs:',
  '      fields:',
  '        - id: a',
  '  - name: ServiceNow',
  '    inputs:',
  '      # what it asks',
  '      fields:',
  '        - id: host',
  '          type: string',
  '    injectors:',
  '      env:',
  '        SN_HOST: "{{ host }}" # the instance',
  '',
].join('\n');

// ─── the definition and the file ──────────────────────────────────────────────

describe('a credential type in the Visual tab', () => {
  test('its fields and back : nothing lost, a value that is no text kept as it is', () => {
    expect(typeOf(draftOf(TYPE))).toEqual(TYPE);
  });
  test('a key the tab does not show is kept', () => {
    const own = { ...TYPE, kind: 'cloud', inputs: { fields: [{ id: 'a', type: 'string', ask_at_runtime: true }] } };
    expect(typeOf(draftOf(own))).toEqual(own);
  });
  test('a secret has no default, a list and a yes or no are never secret', () => {
    const d = draftOf({ name: 'x', inputs: { fields: [{ id: 'a', secret: true }] } });
    Object.assign(d.fields[0], { default: 'typed' });
    expect(typeOf(d).inputs.fields[0]).toEqual({ id: 'a', type: 'string', secret: true });
    Object.assign(d.fields[0], { kind: 'choice', choices: 'eu\n\n us ', default: 'eu' });
    expect(typeOf(d).inputs.fields[0]).toEqual({ id: 'a', type: 'string', choices: ['eu', 'us'], default: 'eu' });
  });
  test('written back into its entry : the comments and the other types as they are', () => {
    const before = typeOf(draftOf(typeListIn(FILE).list[1]));
    const now = structuredClone(before);
    now.inputs.fields.push({ id: 'token', type: 'string', secret: true });
    now.injectors.env.SN_TOKEN = '{{ token }}';
    const text = withTypeFields(FILE, 1, before, now);
    for (const kept of [
      '# the types of the network team',
      '- name: Other # kept',
      '# what it asks',
      '# the instance',
    ]) {
      expect(text).toContain(kept);
    }
    expect(typeListIn(text).list[1].injectors.env).toEqual({ SN_HOST: '{{ host }}', SN_TOKEN: '{{ token }}' });
    expect(withTypeFields(FILE, 1, before, before)).toBe(FILE);
    expect(withTypeFields(FILE, 5, before, now)).toBeNull();
    expect(typeEntryLine(FILE, 1)).toBe(8);
  });
  test('an import : a list under its key, a plain list, one alone ; one without a field left out', () => {
    expect(typesFromYaml(FILE).definitions.map((d) => d.name)).toEqual(['Other', 'ServiceNow']);
    expect(typesFromYaml('- name: a\n  inputs: {fields: [{id: x}]}\n- name: b\n')).toMatchObject({ skipped: 1 });
    expect(typesFromYaml('name: a\ninputs: {fields: [{id: x}]}\n').definitions).toHaveLength(1);
    expect(typesFromYaml('a: [')).toEqual({ error: 'badYaml' });
  });
  test('the Preview : what a job gets, a secret never shown', () => {
    const out = jobPreview(TYPE, { host: 'acme', token: 's3cret' });
    expect(out.extra_vars).toEqual([
      { key: 'snow_url', value: 'https://acme/api' },
      { key: 'snow', value: '{"verify":"True","port":443}' },
    ]);
    expect(out.env).toEqual([{ key: 'SN_TOKEN', value: '********' }]);
    expect(out.files).toEqual([{ key: 'template.key', value: '<key>\n' }]);
  });
});

// ─── a credential made from it ────────────────────────────────────────────────

describe('a custom credential', () => {
  test('how each field is asked, and its value : a default shown, a stored secret never', () => {
    const { fields } = TYPE.inputs;
    expect(fields.map(inputTypeOf)).toEqual(['text', 'password', 'textarea', 'select', 'text']);
    const shown = fields.map((f) => inputValueOf(f, { host: 'acme', token: 'never here' }, { key: 'typed' }));
    expect(shown).toEqual(['acme', '', 'typed', 'eu', true]);
    expect(inputValueOf(fields[4], { verify: false })).toBe(false);
  });

  test('in the dialog : its type and its fields instead of a user and a password, no secret store', () => {
    const settings = getSettings((k) => k).credentials;
    const field = (key) => settings.fields.find((f) => f.key === key);
    const custom = { credential_type: 'custom', custom_type: 'ServiceNow', secret_source: 'store' };
    for (const key of ['user', 'password', 'host', 'login_from_store']) expect(field(key).showWhen(custom)).toBe(false);
    for (const key of ['custom_type', 'inputs']) expect(field(key).showWhen(custom)).toBe(true);
    expect(settings.steps.find((s) => s.key === 'store').when(custom)).toBe(false);
    expect(field('custom_type').choicesWhen({ name: 'x', error: 'no' })).toBe(false);
    expect(field('credential_type').render('custom', custom)).toBe('ServiceNow');
    // another type chosen after its values were typed : none of them saved
    const typed = { name: 'c', inputs: { host: 'a' }, secret_inputs: { token: 'b' } };
    expect(settings.beforeSave({ ...typed, ...custom })).toMatchObject(typed);
    const other = settings.beforeSave({ ...typed, ...custom, credential_type: 'userpass', secret_source: 'local' });
    for (const key of ['custom_type', 'inputs', 'secret_inputs']) expect(other[key]).toBeUndefined();
  });

  test('another type chosen : the values of a field it does not have go', () => {
    const field = getSettings((k) => k).credentials.fields.find((f) => f.key === 'inputs');
    const item = { inputs: { host: 'a', old: 'b' }, secret_inputs: { gone: 'c' } };
    field.props(item).onFields([]);
    expect(item.inputs.old).toBe('b');
    field.props(item).onFields(TYPE.inputs.fields);
    expect([item.inputs, item.secret_inputs]).toEqual([{ host: 'a' }, {}]);
  });
});

describe('the types the New credential dialog offers', () => {
  const own = [
    { value: 'custom', label: 'Custom', hint: 'c' },
    { value: 'ssh', label: 'SSH', hint: 's' },
  ];
  const types = [
    { name: 'ServiceNow', type: { description: 'Tickets\nand more' } },
    { name: 'AWS', type: {} },
    { name: 'Broken', type: {}, error: 'bad' },
  ];

  test('each credential type by its name among the others, one not valid left out', () => {
    const options = credentialTypeOptions(own, types, 'From the Designer');
    expect(options.map((o) => [o.label, o.value, o.hint])).toEqual([
      ['AWS', 'custom', 'From the Designer'],
      ['ServiceNow', 'custom', 'Tickets'],
      ['SSH', 'ssh', 's'],
    ]);
    expect(new Set(options.map((o) => o.id ?? o.value)).size).toBe(3);
    const long = credentialTypeOptions(own, [{ name: 'X', type: { description: 'a'.repeat(200) } }], '');
    expect(long.find((o) => o.label === 'X').hint).toHaveLength(60);
  });

  test('Custom itself while there is none, or none is valid', () => {
    expect(credentialTypeOptions(own, [], '')).toBe(own);
    expect(credentialTypeOptions(own, undefined, '')).toBe(own);
    expect(credentialTypeOptions(own, [types[2]], '')).toBe(own);
  });

  test('only the one chosen is ticked', () => {
    const [aws, snow, ssh] = credentialTypeOptions(own, types, '');
    const item = { custom_type: 'ServiceNow' };
    expect([aws, snow, ssh].map((o) => isChosen(o, 'custom', item))).toEqual([false, true, false]);
    expect([aws, snow, ssh].map((o) => isChosen(o, 'ssh', item))).toEqual([false, false, true]);
  });
});
