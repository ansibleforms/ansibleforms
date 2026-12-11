// ===========================================================================
// THE FORMS, ONE FILE AT A TIME (the Designer)
// ===========================================================================
// The Designer opens on an index of the forms : each form's name, type, icon, categories and
// order, with the file it is in, never its fields. A file's forms are read whole only when the
// user opens one of them (GET /api/v2/config/formsfile). With hundreds of forms the Designer used
// to receive them all, and turn each into its own YAML, before it showed anything.
//
// A save then sends the forms of the files read only, and names those files (files) : the forms
// of every other file are put back from the disk, as they are, so the save writes the same
// document a Designer holding every form would have sent. Form.save never writes a file whose
// forms did not change (sameYaml), so the files the user never opened are never touched.

import yaml from 'yaml'

// what the index gives of each form : what the forms tree, the menu preview, the warnings and
// the form dialogs read of a form the user has not opened
const SUMMARY_KEYS = ['name', 'type', 'icon', 'image', 'tileClass', 'categories', 'order', 'appVersion', 'description', 'roles', 'source', 'repository', 'readOnly']

/**
 * The key of a forms file : its repository (none : local) and its path in it.
 *
 * Args:
 *   repository (string|null|undefined): the forms repository, none for the local forms folder.
 *   source (string): the file, relative to its forms folder.
 *
 * Returns:
 *   string: "<repository>\0<source>".
 */
function formsFileKey(repository, source) {
  return `${repository ?? ''}\0${source}`
}

/**
 * The index of the forms : each form summarized (SUMMARY_KEYS), marked as a summary.
 *
 * Args:
 *   forms (object[]): the forms, as the Designer is given them (each with its source).
 *
 * Returns:
 *   object[]: { ...the summary, summary: true } in the same order.
 */
function formsIndex(forms) {
  return (forms || []).map((f) => {
    const out = { summary: true }
    for (const key of SUMMARY_KEYS) if (f?.[key] !== undefined) out[key] = f[key]
    return out
  })
}

/**
 * The forms of one file, as the Designer is given them.
 *
 * Args:
 *   forms (object[]): the forms, as the Designer is given them.
 *   repository (string|null|undefined): the file's repository, none for the local forms folder.
 *   source (string): the file, relative to its forms folder.
 *
 * Returns:
 *   object[]: its forms, in their order in the file.
 */
function formsOfFile(forms, repository, source) {
  const key = formsFileKey(repository || null, source)
  return (forms || []).filter((f) => formsFileKey(f?.repository || null, f?.source) === key)
}

/**
 * The files a save names (files) as their keys.
 *
 * Args:
 *   files (any): what the request sent : [{ repository, source }].
 *
 * Returns:
 *   Set<string>|null: their keys ; null when none was sent (a save of every form, the API's).
 */
function sentFileKeys(files) {
  if (!Array.isArray(files)) return null
  return new Set(
    files
      .filter((f) => f && typeof f.source === 'string' && f.source)
      .map((f) => formsFileKey(typeof f.repository === 'string' && f.repository ? f.repository : null, f.source)),
  )
}

/**
 * The document a save of some files writes : the one sent, with the forms of every other file
 * added from the disk as the Designer is given them. Its comments are kept : the forms are added
 * to the document as it was parsed.
 *
 * Args:
 *   text (string): the configuration document sent (categories, roles, constants, forms).
 *   shown (object[]): the forms as the Designer is given them (GET /config), read now.
 *   files (Set<string>): the keys of the files whose forms were sent (sentFileKeys).
 *
 * Returns:
 *   string: the whole document.
 *
 * Raises:
 *   Error: the document sent cannot be read.
 */
function withUnsentFiles(text, shown, files) {
  const doc = yaml.parseDocument(String(text ?? ''))
  if (doc.errors.length) throw doc.errors[0]
  if (!doc.contents || !yaml.isMap(doc.contents)) doc.contents = doc.createNode({})
  let seq = doc.get('forms', true)
  if (!yaml.isSeq(seq)) {
    seq = doc.createNode([])
    doc.set('forms', seq)
  }
  for (const f of shown || []) {
    if (!f?.source || files.has(formsFileKey(f.repository || null, f.source))) continue
    // as the Designer sends a form back : without readOnly (its own, told by the server)
    const { readOnly, ...form } = f
    void readOnly
    seq.items.push(doc.createNode(form))
  }
  return doc.toString()
}

export { SUMMARY_KEYS, formsFileKey, formsIndex, formsOfFile, sentFileKeys, withUnsentFiles }
