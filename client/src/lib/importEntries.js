/******************************************************************/
/*                                                                */
/*  What the Designer's Import reads out of a file from the       */
/*  computer : the categories or the constants of a YAML file,    */
/*  the execution environments of one, and the checks of a file     */
/*  uploaded as a new playbook, vars file, workflow file or       */
/*  inventory. Pure : the sections (pages/designer.vue,           */
/*  components/AppProjectFiles.vue, AppRteImages.vue) draw the    */
/*  dialogs and write what was picked.                            */
/*                                                                */
/******************************************************************/
import YAML from 'yaml';
import { isList } from '@/lib/keyFiles';

// ─── reading a YAML file ──────────────────────────────────────────────────────

/**
 * Every document of a YAML text, as plain values ; nothing when one of them does not read (a half
 * read file would import part of it and silently drop the rest).
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   any[]|null: the documents' values (an empty document left out) ; null when the text is not
 *     valid YAML.
 */
export function yamlDocuments(text) {
  let docs;
  try {
    docs = YAML.parseAllDocuments(String(text ?? ''));
  } catch {
    return null;
  }
  // parseAllDocuments gives an empty list for an empty text, and errors on each document
  if (!Array.isArray(docs) || docs.some((d) => d.errors.length > 0)) return null;
  try {
    return docs.map((d) => d.toJS()).filter((v) => v !== null && v !== undefined);
  } catch {
    return null;
  }
}

/**
 * Whether a value is a map (an object, not a list).
 *
 * Args:
 *   value (any): the value.
 *
 * Returns:
 *   boolean: true for a map.
 */
const isMap = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// ─── the categories and the constants ─────────────────────────────────────────

/**
 * The categories or the constants a YAML file gives, whatever shape it has them in : a list of
 * categories or a map of constants, a repository file of them (controller_categories:,
 * controller_constants:), or a base configuration (categories:, constants:). A category without
 * a name, or a name given twice in the file, is skipped.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): categories or constants.
 *
 * Returns:
 *   object: { entries ([name, entry] in their order), skipped (how many were left out) } ;
 *     { error: 'badYaml' } when the text is not valid YAML.
 */
export function keyEntriesFromYaml(text, key) {
  const docs = yamlDocuments(text);
  if (docs === null) return { error: 'badYaml' };
  const list = isList(key);
  const entries = [];
  const seen = new Set();
  let skipped = 0;
  for (const doc of docs) {
    // Step 1 : the value that holds them, unwrapped from a file of them or a base configuration
    let value = doc;
    if (isMap(doc)) {
      for (const wrapper of [`controller_${key}`, key]) {
        const inner = doc[wrapper];
        if (list ? Array.isArray(inner) : isMap(inner)) {
          value = inner;
          break;
        }
      }
    }
    // Step 2 : its entries, a category by its name, a constant by its key
    if (list) {
      if (!Array.isArray(value)) {
        skipped++;
        continue;
      }
      for (const entry of value) {
        const name = isMap(entry) && typeof entry.name === 'string' ? entry.name.trim() : '';
        if (!name || seen.has(name)) {
          skipped++;
          continue;
        }
        seen.add(name);
        entries.push([name, { ...entry, name }]);
      }
    } else {
      if (!isMap(value)) {
        skipped++;
        continue;
      }
      for (const [name, entry] of Object.entries(value)) {
        if (!name || seen.has(name)) {
          skipped++;
          continue;
        }
        seen.add(name);
        entries.push([name, entry]);
      }
    }
  }
  return { entries, skipped };
}

// ─── the execution environments ─────────────────────────────────────────────────

/**
 * The execution environment definitions a YAML file gives : a runner_execution_environments: list (a repository's
 * rte.yaml), a plain list of definitions, or one definition. A definition without a valid name, or
 * a name given twice in the file, is skipped.
 *
 * Args:
 *   text (string): the file's text.
 *   validName (RegExp): the names the server takes (lib/rteImages.js NAME).
 *
 * Returns:
 *   object: { definitions (object[] in their order), skipped } ; { error: 'badYaml' } when the
 *     text is not valid YAML.
 */
export function rteDefinitionsFromYaml(text, validName) {
  const docs = yamlDocuments(text);
  if (docs === null) return { error: 'badYaml' };
  const definitions = [];
  const seen = new Set();
  let skipped = 0;
  for (const doc of docs) {
    // a runner_execution_environments: list (runner_rte: before 7.10.0), a list, or a single
    // definition (a map with its name)
    const listed = isMap(doc) ? [doc.runner_execution_environments, doc.runner_rte].find(Array.isArray) : undefined;
    const items = Array.isArray(doc) ? doc : listed ? listed : isMap(doc) && 'name' in doc ? [doc] : null;
    if (!items) {
      skipped++;
      continue;
    }
    for (const item of items) {
      const name = isMap(item) && typeof item.name === 'string' ? item.name.trim() : '';
      if (!name || !validName.test(name) || seen.has(name)) {
        skipped++;
        continue;
      }
      seen.add(name);
      definitions.push({ ...item, name });
    }
  }
  return { definitions, skipped };
}

// ─── the entries offered ──────────────────────────────────────────────────────

/**
 * The entries the import dialog offers (components/AppImportPickDialog.vue) : each name checked,
 * one the section has already off, unchecked and marked, as the import skips it.
 *
 * Args:
 *   names (string[]): the names read from the file, in their order.
 *   taken (string[]): the names the section has.
 *   takenBadge (string): the mark of a name the section has (its words, translated).
 *
 * Returns:
 *   object[]: [{ name, label, include, disabled, badge }].
 */
export function pickEntries(names, taken, takenBadge) {
  const have = new Set(taken);
  return names.map((name) => {
    const there = have.has(name);
    return { name, label: name, include: !there, disabled: there, badge: there ? takenBadge : '' };
  });
}

// ─── a file uploaded as a new one ─────────────────────────────────────────────

/**
 * Whether a file's name has one of the extensions a section takes.
 *
 * Args:
 *   name (string): the file's name.
 *   extensions (string[]): the extensions without their dot ; none : any file.
 *
 * Returns:
 *   boolean: true when it is taken.
 */
export function fileAccepted(name, extensions) {
  if (!extensions || !extensions.length) return true;
  const ext = String(name || '')
    .split('.')
    .pop()
    .toLowerCase();
  return String(name || '').includes('.') && extensions.includes(ext);
}

/**
 * Why the path of a file uploaded as a new one is refused, as it is typed : a path of the
 * section's folder, its subfolders allowed, that no file nor folder has.
 *
 * Args:
 *   path (string): the path typed.
 *   existing (string[]): the paths of the section's files.
 *   yamlOnly (boolean): only a .yml or .yaml file (vars files, workflows).
 *
 * Returns:
 *   string: '' when it is fine (or empty), else the reason : invalid, notYaml or taken.
 */
export function uploadPathProblem(path, existing, yamlOnly = false) {
  const p = String(path || '').trim();
  if (!p) return '';
  const parts = p.split('/');
  if (p.startsWith('/') || p.includes('\\') || parts.some((s) => !s || s === '.' || s === '..')) return 'invalid';
  if (yamlOnly && !/\.ya?ml$/i.test(p)) return 'notYaml';
  // a file of that path, or a folder of that name
  if ((existing || []).some((e) => e === p || e.startsWith(`${p}/`) || p.startsWith(`${e}/`))) return 'taken';
  return '';
}

/**
 * Why a new inventory's name is refused, as it is typed : a folder name the local inventories and
 * the inventory repositories do not have (in any case).
 *
 * Args:
 *   name (string): the name typed.
 *   taken (string[]): the inventories there are.
 *
 * Returns:
 *   string: '' when it is fine (or empty), else the reason : invalid or taken.
 */
export function inventoryNameProblem(name, taken) {
  const n = String(name || '').trim();
  if (!n) return '';
  if (!/^[A-Za-z0-9._-]+$/.test(n) || n === '.' || n === '..') return 'invalid';
  if ((taken || []).some((t) => String(t).toLowerCase() === n.toLowerCase())) return 'taken';
  return '';
}

/**
 * The name a new inventory gets from its file's : the file's name without its extension, made of
 * the characters a name takes (anything else a dash) ; a name of nothing left : none.
 *
 * Args:
 *   fileName (string): the file's name (hosts.ini, production.yaml).
 *
 * Returns:
 *   string: the name ; '' when nothing usable is left.
 */
export function inventoryNameFrom(fileName) {
  const base = String(fileName || '').replace(/\.(ya?ml|ini|cfg|txt)$/i, '');
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  // a file called inventory.* says nothing of the inventory it is
  return cleaned && cleaned.toLowerCase() !== 'inventory' ? cleaned : '';
}

/**
 * Whether an inventory file is YAML or INI : by its extension, else by its text (a YAML map is a
 * YAML inventory, anything else read as INI, as ansible does).
 *
 * Args:
 *   fileName (string): the file's name.
 *   text (string): its text.
 *
 * Returns:
 *   string: yaml or ini.
 */
export function inventoryFormatOf(fileName, text) {
  if (/\.ya?ml$/i.test(fileName || '')) return 'yaml';
  if (/\.(ini|cfg)$/i.test(fileName || '')) return 'ini';
  const docs = yamlDocuments(text);
  return docs && docs.length === 1 && isMap(docs[0]) ? 'yaml' : 'ini';
}
