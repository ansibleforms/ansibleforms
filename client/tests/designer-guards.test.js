// The designer's lock, address and save guards.
//
// Read from the designer's source, like the other designer tests : the guards live inside
// <script setup> closures and composables that depend on the whole designer state.
import { describe, it, expect } from 'vitest';
import { designerSource, fnBody } from './designerSource';

const src = designerSource();
const fnAt = (name, len) => src.slice(src.indexOf(name), src.indexOf(name) + len);

describe('the designer lock', () => {
  it('keeps every YAML editor read-only without the lock', () => {
    // they were read-only only for a templated config : losing the lock race left them editable
    const editors = src.match(/type="editor"\s*\n\s*:readonly="[^"]*"/g) || [];
    const yaml = editors.filter((e) => e.includes('canDesignForms'));
    // the forms' (AppFormsSection), and the one the categories and the constants share (AppKeySection)
    expect(yaml.length).toBe(2);
    yaml.forEach((e) => expect(e).toMatch(/!lock\?\.match/));
  });

  it('reads the lock back when taking or releasing it fails', () => {
    expect(src).not.toMatch(/lock\.value = undefined;/);
    const set = src.slice(src.indexOf('async function setLock'), src.indexOf('async function restoreBackup'));
    expect(set).toMatch(/catch \(err\) \{[\s\S]*await loadLock\(\);/);
  });

  it('does not take back a lock an admin released', () => {
    const load = fnAt('async function loadLock', 1400);
    expect(load).toMatch(/lock\.value\?\.released/);
    expect(load).toMatch(/t\('designer\.lockReleasedBy'/);
  });
});

describe('the designer address', () => {
  it('Back and Forward open the form the address names', () => {
    const watcher = fnAt('() => route.path,', 2400);
    expect(watcher).toMatch(/address\.form/);
    expect(watcher).toMatch(/currentForm\.value = f\.id/);
  });
});

describe('saving the forms', () => {
  it('has an in-flight flag that keeps a second save out', () => {
    expect(src).toMatch(/const saving = ref\(false\);/);
    expect(src).toMatch(/const busy = computed\(\(\) => [^)]*saving\.value\)/);
    // the whole function (useDesignerConfig), whatever its length
    const save = fnBody(src, 'async function saveForms');
    expect(save).toMatch(/if \(busy\.value\) return;/);
    expect(save).toMatch(/saving\.value = true;/);
    expect(save).toMatch(/finally \{\s*saving\.value = false;/);
  });

  it('the Restore button leaves the confirm flow to restoreBackup', () => {
    expect(src).not.toMatch(/restoreBackup\(\);\s*resetAction\(\);/);
  });
});

describe('a read-only subform (designAllForms off)', () => {
  // the server keeps it as stored : a delete or a move in the designer would be said saved, and be
  // back on the next load
  const body = (name) => fnBody(src, name);

  it('is never deleted nor moved, by its row, its menu or a drag', () => {
    expect(body('function deleteForm(')).toMatch(/refusedReadOnly\(readOnlyForm\(id\), isFormTemplated\(id\)\)/);
    expect(body('function onDragStart(')).toMatch(/if \(readOnlyForm\(id\)\) \{\s*event\.preventDefault\(\);/);
    expect(body('function ctxMoveToFile(')).toMatch(/refusedReadOnly\(readOnlyForm\(/);
    expect(src).toContain(':draggable="!readOnlyForm(n.id)"');
    expect(src).toMatch(/v-if="!readOnlyForm\(n\.id\)"\s+role="button"\s+class="tree-del-btn/);
    expect(src).toMatch(/'ctx-item-disabled': readOnlyForm\(ctxMenu\.target\?\.id\) \}"\s+@click="ctxMoveToFile\(\)"/);
    expect(src).toMatch(
      /'ctx-item-disabled': readOnlyForm\(ctxMenu\.target\?\.id\) \}"\s+@click="ctxDeleteFormFromMenu\(\)"/,
    );
  });

  it('keeps the file and the folder holding it : not renamed, moved nor deleted', () => {
    for (const fn of ['function ctxRenameFile(', 'function confirmDeleteFile(', 'function ctxMoveFileToFolder(']) {
      expect(body(fn)).toMatch(/refusedReadOnly\(fileHoldsReadOnly\(source\), fileTemplated\(source\)\)/);
    }
    expect(body('function confirmDeleteFolder(')).toMatch(
      /refusedReadOnly\(folderHoldsReadOnly\(folder\), folderTemplated\(folder\)\)/,
    );
  });

  it('says it is read only on the Visual tab as on the YAML tab', () => {
    const notices = src.match(/<div v-if="formReadOnly" class="alert alert-secondary py-2 mb-2">/g) || [];
    expect(notices.length).toBe(2);
    const visual = src.slice(src.indexOf('editorView === \'visual\'" class="designer-visual">'));
    expect(visual.indexOf('formReadOnly')).toBeLessThan(visual.indexOf('<AppFormVisualEditor'));
  });
});

describe('a forms file that is a ytt template', () => {
  const body = (name) => fnBody(src, name);

  it('is read only as a read-only subform is, with its own note', () => {
    expect(src).toMatch(/const readOnlyForm = \(id\) => [^;]*isFormTemplated\(id\);/);
    expect(src.match(/t\(readOnlyNote\(isFormTemplated\(currentForm\)\)\)/g)?.length).toBe(2);
  });

  it('gets no form : added, duplicated, dropped, imported, nor a file renamed or moved over it', () => {
    expect(body('function addForm(')).toMatch(/refusedTemplate\(file\)/);
    expect(body('function ctxDuplicateForm(')).toMatch(/refusedReadOnly\(isFormTemplated\(srcId\), true\)/);
    expect(body('function onDropOnFile(')).toMatch(/refusedTemplate\(targetSource\)/);
    expect(body('function onDropOnForm(')).toMatch(/refusedTemplate\(targetMap\.source\)/);
    expect(body('function doImport(')).toMatch(/refusedTemplate\(target\)/);
    expect(body('function doRenameFile(')).toMatch(/refusedTemplate\(newName\)/);
    expect(body('function doMoveFileToFolder(')).toMatch(/refusedTemplate\(newSource\)/);
  });

  it('is not changed by the toolbar : the pickers, an inserted constant, a paste', () => {
    expect(src).toMatch(/const formOnly = [^;]*formReadOnly\.value;/);
    expect(src).toMatch(/run: openInsertConstant,\s+disabled: [^}]*formReadOnly\.value/);
    expect(src).toMatch(/textActions\([^\n]*formReadOnly\.value/);
  });
});
