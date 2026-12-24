// The values of the stored jobs, never with a password : how the stored jobs routes and the MCP
// server read and write them.
//
// A stored job is filtered by its form when it is written (formEngine/output.js
// filterStoredFormData), so no password reaches the database, whatever the browser sent.
//
// Before, a password in a list row, in a yaml subform or stored from a subform's dialog was kept.
// stored_jobs.passwords_removed says which stored jobs were filtered : the ones from before are
// cleaned when the worker starts, and by the daily cleanup (cleanStoredPasswords). One whose form
// cannot be loaded then (its repository is not cloned yet, the form is gone, a subform is missing)
// cannot be cleaned without losing values, as only the form says which ones are passwords. It is
// left as it is, nobody is given its values, not even its owner, and it is tried again.

import CrudModel from '../models/crud.model.js';
import Form from '../models/form.model.js';
import mysql from '../models/db.model.js';
import logger from './logger.js';
import { canonicalJson, filterStoredFormData } from './formEngine/output.js';
import Errors from './errors.js';

// ─── the form that says which values are passwords ───────────────────────────

/**
 * The form of a stored job, whatever the roles of who asks : it only tells which values are
 * passwords. A subform is found too (its dialog stores values under its own name).
 *
 * Args:
 *   name (string): the form's name.
 *
 * Returns:
 *   Promise<object|undefined>: the form with its subforms inlined ; undefined when it cannot be
 *     loaded, or lacks a subform (the passwords in its rows would not be known).
 */
async function formNamed(name) {
  if (!name) return undefined;
  try {
    const form = (await Form.load(null, name))?.forms?.[0];
    if (!form) return undefined;
    const inlined = new Set((form.subforms || []).map((s) => s?.name));
    return [...namedSubforms(form)].every((sub) => inlined.has(sub)) ? form : undefined;
  } catch (err) {
    logger.debug(`The form '${name}' of a stored job cannot be loaded: ${err?.message || err}`);
    return undefined;
  }
}

/**
 * The names of the subforms a form and its inlined subforms use : in list and yaml fields, and in
 * the steps of a wizard.
 *
 * Args:
 *   form (object): the form, its subforms inlined.
 *
 * Returns:
 *   Set<string>: the names.
 */
function namedSubforms(form) {
  const names = new Set();
  for (const step of Array.isArray(form.wizard) ? form.wizard : []) {
    if (step && !step.summary && step.subform) names.add(step.subform);
  }
  for (const holder of [form, ...(form.subforms || [])]) {
    for (const f of holder?.fields || []) {
      if ((f?.type === 'list' || f?.type === 'yaml') && typeof f.subform === 'string' && f.subform) names.add(f.subform);
    }
  }
  return names;
}

/**
 * A form_data read back as an object.
 *
 * Args:
 *   formData (any): the JSON text, or the object itself.
 *
 * Returns:
 *   object|null: the values ; null when they are not an object.
 */
function valuesOf(formData) {
  let values = formData;
  if (typeof formData === 'string') {
    try {
      values = JSON.parse(formData);
    } catch {
      return null;
    }
  }
  return values && typeof values === 'object' && !Array.isArray(values) ? values : null;
}

/**
 * Whether the values are of the kind the form stores : step drafts for a wizard, field values for
 * another form. Filtered by a form of the other kind, all of them would be lost.
 *
 * Args:
 *   form (object): the form.
 *   values (object): the values.
 *
 * Returns:
 *   boolean: true when they are, or when there are none.
 */
function fits(form, values) {
  const wizard = Array.isArray(form.wizard) && form.wizard.length > 0;
  return Object.keys(values).length === 0 || wizard === (values.__wizard__ === true);
}

// ─── reading ─────────────────────────────────────────────────────────────────

/**
 * A stored job as it may be read, by its owner and an admin too : as stored once filtered, else
 * filtered now by its form, or without any value when that form cannot tell its passwords.
 *
 * Args:
 *   row (object): the stored job, as the database has it.
 *   formOf (function): (name) => its form (formNamed).
 *
 * Returns:
 *   Promise<object>: the stored job, without its passwords_removed.
 */
async function readable(row, formOf = formNamed) {
  if (!row) return row;
  const { passwords_removed: removed, ...job } = row;
  if (removed) return job;
  const values = valuesOf(job.form_data);
  const form = values && await formOf(job.form_name);
  return { ...job, form_data: JSON.stringify(form && fits(form, values) ? filterStoredFormData(form, values) : {}) };
}

/**
 * formNamed, each form loaded once : for a list of stored jobs.
 *
 * Returns:
 *   function: (name) => Promise<object|undefined>.
 */
function formsOnce() {
  const forms = new Map();
  return (name) => {
    if (!forms.has(name)) forms.set(name, formNamed(name));
    return forms.get(name);
  };
}

/** Every stored job, without passwords (readable). */
async function findAll() {
  const formOf = formsOnce();
  return Promise.all(((await CrudModel.findAll('stored_jobs')) || []).map((row) => readable(row, formOf)));
}

/** The stored job of an id, without passwords (readable) ; a NotFoundError when there is none. */
async function findById(id) {
  return readable(await CrudModel.findById('stored_jobs', id));
}

// ─── writing ─────────────────────────────────────────────────────────────────

/**
 * The error of values that cannot be stored, with the message the api answers (its key in the
 * locales) next to the English one.
 *
 * Args:
 *   key (string): storedJobFormNotLoaded or storedJobValuesInvalid.
 *   form (string): the form's name.
 *
 * Returns:
 *   BadRequestError: the error.
 */
function refusal(key, form) {
  const err = new Errors.BadRequestError(key === 'storedJobFormNotLoaded'
    ? `Form '${form}' cannot be loaded completely, so values cannot be stored for it`
    : `These are not values form '${form}' can store`);
  err.storedJobRefusal = { key, form: String(form) };
  return err;
}

/**
 * Makes a stored job, its values without passwords.
 *
 * Args:
 *   data (object): its columns.
 *   roles (string[]): the roles of who stores it : a form they may not open is refused as one
 *     that does not exist, so its name is not told. A subform has no roles of its own.
 *
 * Returns:
 *   Promise<number>: its id.
 *
 * Raises:
 *   BadRequestError: a form that cannot be loaded, or values that are not the form's.
 */
async function create(data, roles) {
  const row = { ...data };
  // left out : the required column is refused as any other (CrudModel.create)
  if (row.form_name && row.form_data) {
    row.form_data = filtered(await formToWrite(row.form_name, roles), row.form_name, valuesOf(row.form_data));
    row.passwords_removed = 1;
  }
  return CrudModel.create('stored_jobs', row);
}

/**
 * Changes a stored job, its values without passwords. Values sent back as they were read change
 * nothing when the form cannot be loaded : a stored job not cleaned yet, read without its values,
 * keeps them when only its name is changed.
 *
 * Args:
 *   id (number|string): the stored job.
 *   data (object): the columns to change.
 *   roles (string[]): the roles of who changes it, for a form it is moved to (create).
 *
 * Returns:
 *   Promise<void>
 *
 * Raises:
 *   BadRequestError: a form that cannot be loaded, or values that are not the form's.
 */
async function update(id, data, roles) {
  const change = { ...data };
  if (change.form_data !== undefined || change.form_name !== undefined) {
    const row = await CrudModel.findById('stored_jobs', id);
    const formName = change.form_name ?? row.form_name;
    const moved = formName !== row.form_name;
    if (change.form_data !== undefined || moved) {
      const sent = change.form_data === undefined ? undefined : valuesOf(change.form_data);
      const same = sent === undefined
        || (sent !== null && canonicalJson(sent) === canonicalJson(valuesOf((await readable(row)).form_data)));
      const form = moved ? await formToWrite(formName, roles) : await formNamed(formName);
      const values = same ? valuesOf(row.form_data) : sent;
      if (same && !moved && !(form && values && fits(form, values))) {
        delete change.form_data;
      } else {
        change.form_data = filtered(form, formName, values);
        change.passwords_removed = 1;
      }
    }
  }
  // nothing left to change : not an UPDATE without columns, a syntax error
  if (Object.keys(change).length) await CrudModel.update('stored_jobs', change, id);
}

/**
 * The form values are written for, when this user may open it (create).
 *
 * Args:
 *   name (string): the form.
 *   roles (string[]): the user's roles.
 *
 * Returns:
 *   Promise<object|undefined>: the form ; undefined when it cannot be loaded or is not theirs.
 */
async function formToWrite(name, roles) {
  const form = await formNamed(name);
  return form && (form.type === 'subform' || Form.checkFormRole(form, roles || [])) ? form : undefined;
}

/**
 * The form_data to write.
 *
 * Args:
 *   form (object|undefined): the form.
 *   name (string): its name, for the error.
 *   values (object|null): the values.
 *
 * Returns:
 *   string: the values without passwords, as JSON.
 *
 * Raises:
 *   BadRequestError: no form, or values that are not the form's.
 */
function filtered(form, name, values) {
  if (!form) throw refusal('storedJobFormNotLoaded', name);
  if (!values || !fits(form, values)) throw refusal('storedJobValuesInvalid', name);
  return JSON.stringify(filterStoredFormData(form, values));
}

/** Deletes a stored job. */
async function remove(id) {
  return CrudModel.delete('stored_jobs', id);
}

// ─── the stored jobs from before ─────────────────────────────────────────────

/**
 * Removes the passwords of the stored jobs written before they were filtered, each once. One
 * whose form cannot tell its passwords is left, read without values (readable), named in the log
 * and tried again on the next call.
 *
 * Returns:
 *   Promise<object>: { cleaned, left } - how many were cleaned, and how many are left.
 */
export async function cleanStoredPasswords() {
  // silent : the values must not reach the query log
  const rows = (await mysql.do('SELECT id, name, form_name, form_data FROM AnsibleForms.stored_jobs WHERE passwords_removed = 0', undefined, true)) || [];
  const formOf = formsOnce();
  const left = [];
  let cleaned = 0;
  for (const row of rows) {
    const values = valuesOf(row.form_data);
    const form = values && await formOf(row.form_name);
    if (!form || !fits(form, values)) {
      left.push(row);
      continue;
    }
    // not one saved meanwhile : it was filtered then
    await mysql.do('UPDATE AnsibleForms.stored_jobs SET form_data = ?, passwords_removed = 1 WHERE id = ? AND passwords_removed = 0', [JSON.stringify(filterStoredFormData(form, values)), row.id], true);
    cleaned += 1;
  }
  if (cleaned) logger.notice(`Removed the values of password fields from the stored jobs of before (${cleaned} checked)`);
  if (left.length) {
    const some = left.slice(0, 10).map((r) => `${r.id} '${r.name}' (form '${r.form_name}')`).join(', ');
    logger.warning(`${left.length} stored job(s) may still hold passwords, as their form cannot be loaded or does not match their values: ${some}${left.length > 10 ? ', ...' : ''}. Their values are not shown to anyone. They are checked again every day and at every start ; delete them if their form is gone`);
  }
  return { cleaned, left: left.length };
}

export default { findAll, findById, create, update, delete: remove };
