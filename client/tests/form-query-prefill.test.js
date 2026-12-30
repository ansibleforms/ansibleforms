// AppForm : what the address gives a field (?env=prod), the warnings of a validation rule the
// form engine could not compile, and the spinner of a field that fell back to its default.
//
// Like form-settle.test.js these read the component source rather than mounting it : the
// functions live inside <script setup>, so each is cut out of the source and run on its own,
// with the little state it reads given to it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import en from '../src/locales/en.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(here, '..', 'src/components/AppForm.vue'), 'utf8');

/**
 * The source of a function of AppForm, from its declaration to the next marker.
 *
 * Args:
 *   start (string): the text the function starts with ('function externalQueryValue').
 *   end (string): the text right after it.
 *
 * Returns:
 *   string: the function's source.
 */
const cut = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));

//----------------------------------------------------------------
// the query string's values
//----------------------------------------------------------------

/**
 * What externalQueryValue stores for a field, given a query parameter.
 *
 * Args:
 *   item (object): the field.
 *   queryValue (string|null|Array): the parameter as the router reads it.
 *
 * Returns:
 *   object: externalData after the call ({} when nothing was stored).
 */
function stored(item, queryValue) {
  const externalData = { value: {} };
  const fn = new Function(
    'externalData',
    `${cut('function externalQueryValue', '// first time run')}
    return externalQueryValue;`,
  )(externalData);
  fn(item, queryValue);
  return externalData.value;
}

describe('the query string fills a field', () => {
  it('keeps a repeated parameter as a list on an enum of several values', () => {
    expect(stored({ name: 'env', type: 'enum', multiple: true }, ['a', 'b'])).toEqual({ env: ['a', 'b'] });
    // a bare ?env inside the list carries no value
    expect(stored({ name: 'env', type: 'enum', multiple: true }, ['a', null, 'b'])).toEqual({ env: ['a', 'b'] });
  });

  it('takes the last of a repeated parameter on any other field', () => {
    expect(stored({ name: 'env', type: 'enum' }, ['a', 'b'])).toEqual({ env: 'b' });
    expect(stored({ name: 'env', type: 'text' }, ['a', 'b', null])).toEqual({ env: 'b' });
    expect(stored({ name: 'n', type: 'number' }, ['1', '2'])).toEqual({ n: 2 });
  });

  it('stores nothing a field cannot take, so its own default applies', () => {
    expect(stored({ name: 'env', type: 'enum', multiple: true }, [null])).toEqual({});
    expect(stored({ name: 'env', type: 'text' }, null)).toEqual({});
    expect(stored({ name: 'n', type: 'number' }, 'abc')).toEqual({});
  });

  it('reads a checkbox off in every common spelling', () => {
    for (const off of ['', '0', 'no', 'false', 'OFF'])
      expect(stored({ name: 'c', type: 'checkbox' }, off)).toEqual({ c: false });
    expect(stored({ name: 'c', type: 'checkbox' }, 'yes')).toEqual({ c: true });
  });

  it('never skips the rest of the field setup', () => {
    // the setup's forEach used to return early, leaving fieldOptions[name] undefined
    const setup = cut('// initialize defaults', "fieldOptions.value[item.name]['evalDefault']");
    expect(setup).toContain('externalQueryValue(item, route.query[item.name])');
    expect(setup).not.toMatch(/\breturn\b/);
  });
});

//----------------------------------------------------------------
// the warnings of a rule the engine could not compile
//----------------------------------------------------------------

/**
 * The panel html for an engine warning, with the English messages.
 *
 * Args:
 *   message (string): the engine's warning.
 *
 * Returns:
 *   string: the html ruleWarningHtml builds.
 */
function ruleHtml(message) {
  const t = (key, params = {}) =>
    key
      .split('.')
      .reduce((o, k) => o[k], en)
      .replace(/\{(\w+)\}/g, (_m, k) => params[k]);
  return new Function(
    't',
    `${cut('function escapeWarning', '// a warning the loop can raise')}
    return ruleWarningHtml;`,
  )(t)(message);
}

describe('a validation rule the engine could not compile', () => {
  it('is escaped in the warnings panel', () => {
    const html = ruleHtml(
      "Field 'x': the regex '<img src=x onerror=alert(1)>(' is not valid (Unterminated group); the rule is ignored.",
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;(');
    expect(html).toContain('Unterminated group');
    // translated : the English key's own words
    expect(html).toContain('&#39;x&#39; has a regex that is not valid');
  });

  it('translates the regex shape warning', () => {
    const html = ruleHtml(
      'Field \'<b>y</b>\': regex must be given as { expression: "...", description: "..." }; the rule is ignored.',
    );
    expect(html).toContain('&lt;b&gt;y&lt;/b&gt;');
    expect(html).toContain('A regex must be given as an expression with a description.');
  });

  it('shows any other warning escaped, as it is', () => {
    expect(ruleHtml('<script>x</script>')).toBe('<span class="text-warning">&lt;script&gt;x&lt;/script&gt;</span>');
  });

  it('reaches the panel through ruleWarningHtml only', () => {
    expect(src).toContain('warn: (w) => warnings.value.push(ruleWarningHtml(w))');
  });
});

//----------------------------------------------------------------
// a field that fell back to its default
//----------------------------------------------------------------

describe('a field settled on its default stops spinning', () => {
  it('counts the default status as settled, like an error', () => {
    const lists = src.match(/\[[^\]]*'fixed', 'variable'[^\]]*\]\.includes\(dynamicFieldStatus\[field\.name\]\)/g);
    expect(lists.length).toBe(2);
    lists.forEach((l) => expect(l).toContain("'default'"));
  });
});

//----------------------------------------------------------------
// a plain field reset while the form is restored (#1261)
//----------------------------------------------------------------

/**
 * The restore state after resetField ran on a field during initialisation, with the real
 * isPrefillPending, applyPrefill and resetField of AppForm.
 *
 * Args:
 *   isDynamic (boolean): whether the field has a query or an expression.
 *   fromUser (boolean): whether what it reads of an earlier step was changed by the user.
 *
 * Returns:
 *   object: { applied, value } of the field 'node_count', whose own default is 1.
 */
function afterReset(isDynamic, fromUser = false) {
  const ref = (value) => ({ value });
  const state = {
    isInitializing: ref(true),
    prefillValues: ref({ node_count: 3 }),
    prefillApplied: ref({ node_count: true }),
    prefillFlagged: ref({}),
    prefillApplyCount: ref({}),
    protectedFields: ref({}),
    progressCounter: ref(0),
    fieldOptions: ref({ node_count: { isDynamic } }),
    form: ref({ node_count: 3 }),
    defaults: ref({}),
    noAnswer: ref({}),
    earlierPaths: ref({ node_count: ['__parent__.basics.size'] }),
    props: { earlierSteps: { changed: () => fromUser } },
  };
  const fns = new Function(
    ...Object.keys(state),
    `const toRaw = (v) => v;
    const t = (k) => k;
    const MAX_PREFILL_APPLIES = 5;
    const flagPrefill = (name, reason) => { prefillFlagged.value[name] = reason; };
    const prefillMatchesOptions = () => true;
    const setFieldStatus = () => {}; // a no-op on a plain field, as the real one is
    const bumpFieldGeneration = () => {};
    // initiateDefaults hands the restored value back as the default while initialising
    const initiateDefaults = (name) => { defaults.value[name] = prefillValues.value[name] ?? 1; };
    const followsUser = {};
    const isUnanswered = () => false;
    const unansweredThen = new Set();
    ${cut('function followUser(', 'function resetField')}
    ${cut('function isPrefillPending', '// give up on restoring')}
    ${cut('function applyPrefill(', '//------')}
    ${cut('function resetField', '// reset number field')}
    return { resetField };`,
  )(...Object.values(state));
  fns.resetField('node_count');
  return { applied: !!state.prefillApplied.value.node_count, value: state.form.value.node_count };
}

describe('a plain field reset while the form is restored', () => {
  it('is restored again at once : the loop never would, and it was reported as never produced', () => {
    expect(afterReset(false)).toEqual({ applied: true, value: 3 });
  });

  it('a field with a query or an expression is still left to the loop', () => {
    expect(afterReset(true)).toEqual({ applied: false, value: 3 });
  });

  it('follows what the user changed meanwhile, its stored value given up', () => {
    expect(afterReset(false, true).value).toBe(1);
    expect(afterReset(true, true).value).toBe(1);
  });
});

/**
 * Whether a field counts as changed by the user, with the real noteTouched and isUserChanged of AppForm.
 *
 * Args:
 *   steps (function): what happens to the field 'env' : receives { form, noteTouched, followUser, answer }.
 *   stored (object): the values the form restores.
 *   answered (boolean): whether the field was worked out before the user went into one to change it.
 *   field (object): what the form says of the field, beside its name.
 *
 * Returns:
 *   boolean: isUserChanged's answer.
 */
function changedAfter(steps, stored = {}, answered = true, field = {}) {
  const form = { value: { env: 'dev' } };
  const fns = new Function(
    'form',
    'prefillValues',
    'isUnanswered',
    'props',
    `const toRaw = (v) => v; let touchedAt = {}; let unansweredThen = new Set(); const followsUser = {};
    const isInitializing = { value: true }; const fieldOptions = { value: { env: {} } };
    ${cut('function optionMatchesValue(', 'function prefillMatchesOptions')}
    ${cut('function noteTouched(', '/**')}
    ${cut('function holdsStill(', '/**')}
    ${cut('function isUserChanged(', '/**')}
    ${cut('function followUser(', 'function resetField')}
    return { noteTouched, isUserChanged, followUser };`,
  )(form, { value: stored }, () => !answered, { currentForm: { fields: [{ name: 'env', ...field }] } });
  // its first answer may come between the two, of what is being typed
  const answer = () => (answered = true);
  steps({ form: form.value, noteTouched: fns.noteTouched, followUser: fns.followUser, answer });
  return fns.isUserChanged('env');
}

describe('a value changed by the user', () => {
  it('is one the user went into, and that is another now', () => {
    const typed = ({ form, noteTouched }) => {
      noteTouched('env');
      form.env = 'prod';
    };
    expect(changedAfter(typed)).toBe(true);
    expect(changedAfter(({ noteTouched }) => noteTouched('env'))).toBe(false);
  });

  it('is not one worked out again that comes out the same', () => {
    const workedOut =
      (value) =>
      ({ form, followUser }) => {
        followUser('env');
        form.env = undefined;
        // a second change before the answer : what it held first still counts
        followUser('env');
        form.env = value;
      };
    expect(changedAfter(workedOut('dev'))).toBe(false);
    expect(changedAfter(workedOut('prod'))).toBe(true);
    // not worked out yet when the user changed what it reads : as it was stored
    expect(changedAfter(workedOut('prod'), { env: 'prod' }, false)).toBe(false);
    expect(changedAfter(workedOut('prod'), { env: 'test' }, false)).toBe(true);
  });

  it('is one first worked out from what the user was typing', () => {
    const typing = ({ form, noteTouched, followUser, answer }) => {
      noteTouched('prefix');
      form.env = 'prod';
      answer();
      followUser('env');
    };
    expect(changedAfter(typing, { env: 'test' }, false)).toBe(true);
  });

  it('is not one its component or the form wrote on its own', () => {
    expect(changedAfter(({ form }) => (form.env = 'prod'))).toBe(false);
    // gone into while empty, then given its stored value back
    const restoredLater = ({ form, noteTouched }) => {
      form.env = undefined;
      noteTouched('env');
      form.env = 'prod';
    };
    expect(changedAfter(restoredLater, { env: 'prod' })).toBe(false);
  });
});

describe('a dropdown gone into while its form loads', () => {
  // the user only opens it ; its options come, and it writes its stored choices back itself
  const opened =
    (value) =>
    ({ form, noteTouched }) => {
      form.env = undefined;
      noteTouched('env');
      form.env = value;
    };
  const row = (name, more = {}) => ({ name, ...more });

  it('is not changed by the same rows, in the order or with the columns of the options now', () => {
    const several = { type: 'enum', multiple: true };
    const env = [row('prod'), row('test')];
    expect(changedAfter(opened([row('test'), row('prod')]), { env }, true, several)).toBe(false);
    const one = { type: 'enum', valueColumn: 'name' };
    expect(changedAfter(opened(row('prod', { hosts: 4 })), { env: row('prod', { hosts: 3 }) }, true, one)).toBe(false);
  });

  it('is changed by another choice, one more or none', () => {
    const several = { type: 'enum', multiple: true, valueColumn: 'name' };
    const env = [row('prod'), row('test')];
    for (const value of [[row('prod')], [row('prod'), row('dev')], [...env, row('dev')], undefined])
      expect(changedAfter(opened(value), { env }, true, several)).toBe(true);
    // the order of any other list is the user's
    expect(changedAfter(opened(['b', 'a']), { env: ['a', 'b'] }, true, { type: 'list' })).toBe(true);
  });
});

//----------------------------------------------------------------
// the reserved field names
//----------------------------------------------------------------

/**
 * The warnings of the reserved names a form's fields get when it opens.
 *
 * Args:
 *   names (string[]): the fields' names.
 *
 * Returns:
 *   string[]: the warnings' texts, one "<key> <field>" each.
 */
function reservedWarnings(names) {
  const block = cut('  const reservedNames = [', '  // do the analysis');
  const warnings = { value: [] };
  const t = (key, values) => (values ? `${key} ${values.field}` : key);
  new Function('props', 'warnings', 'warnHtml', 't', 'toast', block)(
    { currentForm: { fields: names.map((name) => ({ name })) } },
    warnings,
    (text) => text,
    t,
    { error: () => {} },
  );
  return warnings.value;
}

describe('a field with a reserved name', () => {
  it('__previous_jobid__, which the load action fills, gives no warning', () => {
    expect(reservedWarnings(['__previous_jobid__', '__template__', 'env'])).toEqual([]);
  });

  it('an internal or an unknown one still does', () => {
    expect(reservedWarnings(['__user__', '__mine__'])).toEqual([
      'form.warnReservedName __user__',
      'form.warnReservedPrefix __mine__',
    ]);
  });
});
