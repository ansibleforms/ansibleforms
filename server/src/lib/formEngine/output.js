'use strict';
import { getFieldValue } from './placeholders.js';

/**
 * Turn raw field values into the extravars a browser submission sends.
 *
 * MIRROR of client/src/lib/Helpers.js buildFormOutput / deepClone and of
 * client/src/pages/form.vue submitForm + getFilteredRawFormData. Keep in sync.
 */

/**
 * The marker keys a `list` field sets on its rows (AppListField) : the configured names,
 * and `__inserted__` for new rows when rows can be deleted or updated but no insertMarker
 * is given - so a freshly added row stays removable. Empty string : no such marker.
 */
export function listMarkers(field) {
  const f = field || {};
  let insert = f.insertMarker || '';
  if (!insert && (f.allowDelete === false || f.deleteMarker || f.updateMarker)) insert = '__inserted__';
  // protect is read from the row, never set by the list : kept in the output all the same
  return { insert, update: f.updateMarker || '', delete: f.deleteMarker || '', protect: f.protectMarker || '' };
}

export function deepClone(o) {
  if (o === undefined) return o;
  try {
    return JSON.parse(JSON.stringify(o));
  } catch {
    return undefined;
  }
}

/**
 * @param {object[]} fields
 * @param {object} raw                 name -> raw value
 * @param {object} [opts]
 * @param {function} [opts.isVisible]  (field) => boolean
 * @param {object} [opts.overrides]    name -> value used instead of raw[name]
 * @param {object[]} [opts.subforms]   subform definitions, for list rows
 */
export function buildFormOutput(fields, raw, opts = {}) {
  const isVisible = opts.isVisible || (() => true);
  const overrides = opts.overrides || {};
  const subforms = opts.subforms || [];
  const subformByName = Object.fromEntries((subforms || []).map((s) => [s.name, s]));
  const fd = {};
  (fields || []).forEach((item) => {
    if (!item || !item.name) return;
    if (item.name === '__user__') return;
    if (item.name === '__parent__') return;
    if (item.output === false) return;
    if (!isVisible(item)) return;

    const outputObject =
      item.outputObject ||
      item.type === 'expression' ||
      item.type === 'file' ||
      item.type === 'list' ||
      item.type === 'yaml' ||
      item.type === 'datetime' ||
      false;

    let outputValue = (item.name in overrides) ? overrides[item.name] : deepClone(raw?.[item.name]);

    if (item.type === 'datetime' && item.dateType === 'month' && outputValue && typeof outputValue === 'object') {
      outputValue = {
        ...outputValue,
        month: typeof outputValue.month === 'number' ? outputValue.month + 1 : outputValue.month,
      };
    }

    if (!outputObject) {
      outputValue = getFieldValue(outputValue, item.valueColumn || '', true);
    }

    if (outputValue && typeof outputValue === 'object' && !Array.isArray(outputValue) && '__output__' in outputValue) {
      outputValue = outputValue.__output__;
    }

    if (item.type === 'list' && Array.isArray(outputValue)) {
      const sub = (typeof item.subform === 'string') ? subformByName[item.subform] : item.subform;
      if (sub && Array.isArray(sub.fields)) {
        // a row is rebuilt from its subform's fields ; the row-state markers are not fields,
        // so they are carried over - without them a soft-deleted row reached the playbook
        // looking exactly like a live one
        const markers = Object.values(listMarkers(item)).filter(Boolean);
        outputValue = outputValue.map((row) => {
          const out = buildFormOutput(sub.fields, row || {}, { subforms });
          for (const m of markers) if (row?.[m]) out[m] = row[m];
          return out;
        });
      }
    }

    const fieldmodel = [].concat(item.model || []);
    if (fieldmodel.length === 0) {
      fd[item.name] = deepClone(outputValue);
      return;
    }

    fieldmodel.forEach((f) => {
      f.split(/\s*\.\s*/).reduce((master, obj, level, arr) => {
        let arrsplit;
        if (level === arr.length - 1) {
          if (obj.match(/.*\[[0-9]+\]$/)) {
            arrsplit = obj.split(/\[([0-9]+)\]$/);
            if (master[arrsplit[0]] === undefined) master[arrsplit[0]] = [];
            if (master[arrsplit[0]][arrsplit[1]] === undefined) master[arrsplit[0]][arrsplit[1]] = {};
            master[arrsplit[0]][arrsplit[1]] = outputValue;
            return master[arrsplit[0]][arrsplit[1]];
          }
          if (master[obj] === undefined) {
            master[obj] = outputValue;
          } else if (typeof master[obj] !== 'object' || master[obj] === null || typeof outputValue !== 'object' || outputValue === null) {
            master[obj] = outputValue;
          } else {
            master[obj] = { ...master[obj], ...outputValue };
          }
          return master[obj];
        }
        if (obj.match(/.*\[[0-9]+\]$/)) {
          arrsplit = obj.split(/\[([0-9]+)\]$/);
          if (master[arrsplit[0]] === undefined) master[arrsplit[0]] = [];
          if (master[arrsplit[0]][arrsplit[1]] === undefined) master[arrsplit[0]][arrsplit[1]] = {};
          return master[arrsplit[0]][arrsplit[1]];
        }
        if (typeof master !== 'object' || master === null) return {};
        if (master[obj] === undefined) master[obj] = {};
        return master[obj];
      }, fd);
    });
  });
  return fd;
}

/**
 * Read a value back out of modelled extravars, at a `model` path as buildFormOutput writes it
 * (`a.b.c`, `list[2].name`). Undefined when any step is missing.
 */
export function readModelPath(obj, modelPath) {
  let cur = obj;
  for (const part of String(modelPath).split(/\s*\.\s*/)) {
    if (cur == null || typeof cur !== 'object') return undefined;
    const m = part.match(/^(.*)\[([0-9]+)\]$/);
    cur = m ? cur[m[1]]?.[m[2]] : cur[part];
  }
  return cur;
}

/**
 * The extravars and credentials a launch submits for a resolved form (resolveForm's result),
 * exactly as form.vue submitForm builds them : buildFormOutput over the visible fields, with
 * `overrides` for the uploaded files, and the credentials read from that output.
 */
export function buildLaunchPayload(res, subforms = [], { overrides = {} } = {}) {
  const extravars = buildFormOutput(res._fields, res._values, {
    isVisible: (f) => !!res._visibility[f.name],
    overrides,
    subforms: subforms || [],
  });
  return { extravars, credentials: collectCredentials(res._fields, extravars) };
}

/** form.vue submitForm : credentials come from the MODELLED output of asCredential fields. */
export function collectCredentials(fields, extravars) {
  const credentials = {};
  (fields || []).filter((f) => f?.asCredential === true).forEach((f) => {
    credentials[f.name] = extravars?.[f.name];
  });
  return credentials;
}

/** form.vue getFilteredRawFormData : the values kept for a relaunch. */
export function filterRawFormData(fields, values, subforms = []) {
  const out = {};
  (fields || []).forEach((field) => {
    const name = field?.name;
    if (!name || !(name in (values || {}))) return;
    if (field.type === 'constant' || field.type === 'password') return;
    // No name-based exclusion : only DECLARED fields are walked here, so a field named
    // server, database or metadata is the user's own input. Dropping those names lost them
    // from the relaunch values, and validateLaunch then judged the launch without them.
    // a yaml field with a subform is one such row
    out[name] = holdsRows(field) ? stripRowPasswords(field, values[name], subforms) : values[name];
  });
  return out;
}

/**
 * What a wizard keeps of its step drafts for a relaunch or a stored job : each draft filtered by
 * its step's subform (filterRawFormData, so no password), and the skips of its optional steps
 * only. A step is named as the browser and the drafts name it (its name, else its subform) ; the
 * summary step and a step without a subform hold no draft.
 *
 * Args:
 *   formObj (object): the wizard form, its subforms inlined.
 *   drafts (object): the step drafts, by step name.
 *   skipped (object): the skipped steps, by step name.
 *
 * Returns:
 *   object: `{ __wizard__: true, drafts, skipped }`, filtered.
 */
export function filterWizardRawFormData(formObj, drafts, skipped) {
  const subforms = formObj?.subforms || [];
  const kept = {};
  const skips = {};
  for (const step of formObj?.wizard || []) {
    if (!step || step.summary || !step.subform) continue;
    const name = step.name || step.subform;
    const sub = subforms.find((s) => s?.name === step.subform);
    const draft = drafts?.[name];
    if (sub && draft && typeof draft === 'object' && !Array.isArray(draft)) kept[name] = filterRawFormData(sub.fields || [], draft, subforms);
    if (step.optional === true && skipped?.[name] === true) skips[name] = true;
  }
  return { __wizard__: true, drafts: kept, skipped: skips };
}

/**
 * The values of a form as a stored job keeps them : its fields' values without the passwords, at
 * any depth, and without what the form does not have (filterRawFormData). A wizard's are its step
 * drafts (filterWizardRawFormData), with the steps marked completed ; values that are no step
 * drafts are none of a wizard's. The browser's Store and the server both filter with this.
 *
 * Args:
 *   formObj (object): the form, or the subform stored from its dialog, its subforms inlined.
 *   values (object): the raw values.
 *
 * Returns:
 *   object: the values to store.
 */
export function filterStoredFormData(formObj, values) {
  if (!Array.isArray(formObj?.wizard) || !formObj.wizard.length) {
    return filterRawFormData(formObj?.fields, values, formObj?.subforms || []);
  }
  if (values?.__wizard__ !== true) return {};
  const kept = filterWizardRawFormData(formObj, values.drafts, values.skipped);
  if (!values.completed || typeof values.completed !== 'object') return kept;
  const steps = formObj.wizard.filter((step) => step && !step.summary).map((step) => step.name || step.subform);
  return { ...kept, completed: Object.fromEntries(steps.filter((name) => values.completed[name] === true).map((name) => [name, true])) };
}

function subformFor(field, subforms) {
  return (typeof field?.subform === 'string') ? (subforms || []).find((s) => s?.name === field.subform) : field?.subform;
}

function deleteAtPath(obj, modelPath) {
  const parts = String(modelPath).split(/\s*\.\s*/);
  const last = parts.pop();
  const parent = parts.length ? readModelPath(obj, parts.join('.')) : obj;
  if (!parent || typeof parent !== 'object') return;
  const m = last.match(/^(.*)\[([0-9]+)\]$/);
  if (m) {
    const arr = parent[m[1]];
    if (Array.isArray(arr) && arr[m[2]] !== undefined) arr[m[2]] = undefined;
  } else {
    delete parent[last];
  }
}

/** Whether a field's value is made of rows of a subform : a list's, or the one of a yaml field. */
function holdsRows(field) {
  return field?.type === 'list' || (field?.type === 'yaml' && !!field.subform);
}

/**
 * The modelled output of rows (a row's __output__, or the rows nested in it) without its
 * passwords, changed in place. A nested value is read under its field's name as well as at its
 * model : one that never went through the subform editor is output as it is.
 *
 * Args:
 *   sub (object): the rows' subform.
 *   outRows (any): the rows, or the one row of a yaml field.
 *   subforms (object[]): the form's subforms.
 */
function stripOutputPasswords(sub, outRows, subforms) {
  for (const out of [].concat(outRows)) {
    if (!out || typeof out !== 'object') continue;
    for (const f of sub?.fields || []) {
      if (!f?.name) continue;
      const paths = [f.name, ...[].concat(f.model || [])];
      if (f.type === 'password') paths.forEach((p) => deleteAtPath(out, p));
      else if (holdsRows(f)) paths.forEach((p) => stripOutputPasswords(subformFor(f, subforms), readModelPath(out, p), subforms));
    }
  }
}

/**
 * Rows of a subform as they are stored : without the values of their password fields, at any
 * depth - the rows of a list or yaml field inside a row, and each row's __output__, included.
 *
 * Args:
 *   field (object): the list or yaml field.
 *   value (any): its rows, or the one row of a yaml field.
 *   subforms (object[]): the form's subforms.
 *
 * Returns:
 *   any: a copy without the passwords ; the value itself when it has no rows.
 */
function stripRowPasswords(field, value, subforms) {
  const sub = subformFor(field, subforms);
  if (!sub || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((row) => (Array.isArray(row) ? row : stripRowPasswords(field, row, subforms)));
  const copy = { ...value };
  for (const f of sub.fields || []) {
    if (!f?.name || !(f.name in copy)) continue;
    if (f.type === 'password') delete copy[f.name];
    else if (holdsRows(f)) copy[f.name] = stripRowPasswords(f, copy[f.name], subforms);
  }
  if (copy.__output__ && typeof copy.__output__ === 'object') {
    copy.__output__ = deepClone(copy.__output__);
    stripOutputPasswords(sub, copy.__output__, subforms);
  }
  return copy;
}

/**
 * Where a field's value lands in the modelled output, exactly as buildFormOutput writes it : each
 * of its models split on its dots (spaces around them allowed), `list[2]` a key and an index ; a
 * field without a model under its name as it is, a dot in it included.
 *
 * Args:
 *   field (object): the field.
 *
 * Returns:
 *   string[][]: the keys to follow, one list per model.
 */
function modelPaths(field) {
  const models = [].concat(field.model || []);
  if (!models.length) return [[field.name]];
  return models.map((model) => String(model).split(/\s*\.\s*/).flatMap((part) => {
    const m = part.match(/^(.*)\[([0-9]+)\]$/);
    return m ? [m[1], m[2]] : [part];
  }));
}

/**
 * A copy of modelled output with the value of every password-typed field replaced, at its model
 * path, list rows and yaml subforms included. An empty value stays empty.
 *
 * Args:
 *   data (any): the modelled output (extravars).
 *   fields (object[]): the form's fields.
 *   subforms (object[]): the form's subforms, by name.
 *   fn (function): (value, path) => the new value ; path the keys followed to it.
 *
 * Returns:
 *   any: the copy ; undefined when the data cannot be copied.
 */
export function mapPasswords(data, fields, subforms, fn) {
  const cloned = deepClone(data);
  const subformByName = Object.fromEntries((subforms || []).map((s) => [s.name, s]));
  const own = (target, key) => (target && typeof target === 'object' && Object.hasOwn(target, key) ? target[key] : undefined);
  const walk = (target, fieldDefs, at) => {
    if (!target || typeof target !== 'object' || !Array.isArray(fieldDefs)) return;
    for (const f of fieldDefs) {
      if (!f || !f.name || f.output === false) continue;
      const sub = (typeof f.subform === 'string') ? subformByName[f.subform] : f.subform;
      for (const path of modelPaths(f)) {
        const last = path[path.length - 1];
        const parent = path.slice(0, -1).reduce(own, target);
        const value = own(parent, last);
        const here = [...at, ...path];
        if (f.type === 'password') {
          if (value != null && value !== '') parent[last] = fn(value, here);
        } else if (f.type === 'list' && Array.isArray(value)) {
          value.forEach((row, i) => walk(row, sub?.fields, [...here, String(i)]));
        } else if (f.type === 'yaml' && !Array.isArray(value)) {
          walk(value, sub?.fields, here);
        }
      }
    }
  };
  walk(cloned, fields, []);
  return cloned;
}

/**
 * A copy of `data` with the values of password-typed fields replaced by a mask, for display
 * only. MIRROR of client/src/lib/Helpers.js maskPasswordsForDisplay.
 */
export function maskPasswords(data, fields, subforms = []) {
  if (data == null || !Array.isArray(fields)) return data;
  return mapPasswords(data, fields, subforms, () => '********') ?? data;
}

/** JSON with object keys sorted at every level, so equal data always hashes the same. */
export function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',') + ']';
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export default { listMarkers, deepClone, buildFormOutput, buildLaunchPayload, readModelPath, collectCredentials, filterRawFormData, filterWizardRawFormData, filterStoredFormData, mapPasswords, maskPasswords, canonicalJson };
