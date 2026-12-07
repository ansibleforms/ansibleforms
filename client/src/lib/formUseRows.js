/******************************************************************/
/*                                                                */
/*  The Used by rows of the forms and of the designer's workflows */
/*  that name a record : a credential's page (credential.vue) and */
/*  a database's (database.vue). The server scans them            */
/*  (lib/formLinks.js formCredentials, models/workflowRun.js      */
/*  workflowCredentials) : each form with the names it gives and  */
/*  where ; a row per form and name.                              */
/*                                                                */
/******************************************************************/
import { slugOf } from '@/lib/formsPath';

/**
 * Whether a credential's name fits a name a form builds when it runs : each placeholder
 * ($(field), {{ var }}, ${var}) stands for any text.
 *
 * Args:
 *   pattern (string): the name as the form writes it, such as `$(env)-db`.
 *   name (string): the credential's name.
 *
 * Returns:
 *   boolean: true when the form may build that name.
 */
export function fitsPattern(pattern, name) {
  const parts = String(pattern).split(/\$\([^)]*\)|\{\{[^}]*\}\}|\$\{[^}]*\}/);
  const regex = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+');
  return new RegExp(`^${regex}$`).test(String(name));
}

/**
 * The Used by rows of the forms, or of the designer's workflows : one per form (or workflow) and
 * credential it names, saying where (the server's scans : lib/formLinks.js formCredentials,
 * models/workflowRun.js workflowCredentials).
 *
 * Args:
 *   forms (object[]): { name, description, credentials: [{ name, where }] } each.
 *   kind (string): 'form' (a row opens the form in the designer) or 'workflow' (the designer's
 *     Workflows, whose file the row names : the designer opens no file by its address).
 *
 * Returns:
 *   object[]: the rows, each { name, description, credential, how, kind, to }.
 */
export function formRows(forms, kind = 'form') {
  const rows = [];
  for (const f of forms) {
    const byCredential = new Map();
    for (const c of f.credentials || []) byCredential.set(c.name, [...(byCredential.get(c.name) || []), c.where]);
    for (const [credentialName, places] of byCredential) {
      rows.push({
        name: f.name,
        description: f.description,
        credential: credentialName,
        how: places.join(', '),
        kind,
        to: kind === 'form' ? `/designer/forms/${slugOf(f.name)}` : `/designer/workflows#${slugOf(f.name)}`,
      });
    }
  }
  return rows;
}

/**
 * The Used by rows of a credential for the forms that build its name when they run (#1620) : one
 * per form whose built name ($(field), {{ var }}, ${var} in it) fits the credential's, in the
 * shape formRows gives, its how the places and the patterns that fit.
 *
 * Args:
 *   forms (object[]): the forms, with dynamic [{ where, pattern }] (/api/v2/config/formscredentials).
 *   credentialName (string): the credential's name.
 *
 * Returns:
 *   object[]: the rows, as formRows.
 */
export function dynamicFormRows(forms, credentialName) {
  if (!credentialName) return [];
  const rows = [];
  for (const f of forms) {
    const places = (f.dynamic || []).filter((d) => fitsPattern(d.pattern, credentialName));
    if (!places.length) continue;
    rows.push({
      name: f.name,
      description: f.description,
      credential: credentialName,
      how: places.map((d) => `${d.where}: ${d.pattern}`).join(', '),
      kind: 'form',
      to: `/designer/forms/${slugOf(f.name)}`,
    });
  }
  return rows;
}

/**
 * Rows joined by their link : a form that names a credential and builds it too is one row, its
 * hows together (AppLinkedTable keys its rows by their link).
 *
 * Args:
 *   rows (object[]): the rows, each with to and how.
 *
 * Returns:
 *   object[]: the rows, one per link, in their first order.
 */
export function joinRowsByLink(rows) {
  const byLink = new Map();
  for (const r of rows) {
    const seen = byLink.get(r.to);
    if (!seen) byLink.set(r.to, { ...r });
    else if (r.how) seen.how = [seen.how, r.how].filter(Boolean).join(', ');
  }
  return [...byLink.values()];
}

// where a form names a database : a field's dbConfig (lib/formLinks.js credentialsOfForm says
// "field <name> (dbConfig)")
const DB_CONFIG = /\(dbConfig\)$/;
// the field a dbConfig is in : "field <name> (dbConfig)"
const FIELD_OF = /^field (.+) \(dbConfig\)$/;

/**
 * The Used by rows of a database of Connections > Databases : the forms whose fields name it in
 * their dbConfig, by its name, or by its credential's (a form of before databases, which names the
 * credential and connects the same way). As the server counts them (models/database.model.js
 * formCounts).
 *
 * Args:
 *   forms (object[]): the forms, as /api/v2/config/formscredentials lists them.
 *   database (object): the database ({ name, credential }).
 *
 * Returns:
 *   object[]: the rows (formRows), one per form (its name and description) with the fields that
 *     query it (fields), keyed by the form (key : a form naming the database and its credential is
 *     one row).
 */
export function databaseFormRows(forms, database) {
  if (!database) return [];
  const names = [database.name, database.credential].filter(Boolean);
  const naming = (forms || []).map((f) => ({
    ...f,
    credentials: (f.credentials || []).filter((c) => DB_CONFIG.test(c.where) && names.includes(c.name)),
  }));
  // step 1 : a row per form and name, as the credentials' Used by ; step 2 : one per form, with
  // the fields that query it ("field srv (dbConfig)" : srv)
  const rows = new Map();
  for (const f of naming.filter((x) => x.credentials.length)) {
    const fields = [...new Set(f.credentials.map((c) => FIELD_OF.exec(c.where)?.[1]).filter(Boolean))];
    for (const r of formRows([f])) if (!rows.has(r.to)) rows.set(r.to, { ...r, key: r.to, fields: fields.join(', ') });
  }
  return [...rows.values()];
}

/**
 * The rows of a registry's Used by tab : the execution environments whose registry: names it, as
 * the server lists them on the registry (used_by). A row opens the Designer's runtime
 * environments, where it is defined.
 *
 * Args:
 *   registry (object|null): the registry as its page read it ({ used_by: [{ name, repository,
 *     file }] }).
 *
 * Returns:
 *   object[]: the rows, one per execution environment : { key, name, repository, file, to }.
 */
export function registryImageRows(registry) {
  // step 1 : nothing read yet, or nothing naming it
  const list = Array.isArray(registry?.used_by) ? registry.used_by : [];
  // step 2 : a row each, keyed by where it is defined (two of a name in two files are two rows)
  return list
    .filter((u) => u?.name)
    .map((u) => ({
      key: `${u.repository || ''}/${u.file || ''}/${u.name}`,
      name: u.name,
      repository: u.repository || '',
      file: u.file || '',
      to: '/designer/rteimages',
    }));
}
