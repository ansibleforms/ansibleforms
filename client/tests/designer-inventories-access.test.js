// The designer's Inventories tab for a designer without the connections settings.
//
// A new inventory is local ; its Push makes it a new repository : the push dialog mounts the repositories' New dialog
// (AppAdminMulti), which reads /api/v2/repository/ and /api/v2/credential/. Both answer 403
// without showSettings or showConnectionsSettings, loadList returned undefined and the dialog's
// `[{...}, ...list]` threw "TypeError: t is not iterable" on every visit of the tab.
//
// Read from the sources, like the other designer tests : the code lives inside <script setup>
// closures that depend on the whole page state.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '..', file), 'utf8');
const designer = read('src/pages/designer.vue');
const multi = read('src/components/AppAdminMulti.vue');
const files = read('src/components/AppProjectFiles.vue');

describe('an admin list that cannot be read', () => {
  it('loadList gives an empty list, never undefined', () => {
    // every caller spreads or filters the list : undefined threw in each of them
    const fn = multi.slice(multi.indexOf('async function loadList'), multi.indexOf('const loadingItem'));
    const failed = fn.slice(fn.indexOf('} catch (err) {'));
    expect(failed).toMatch(/toast\.error\([\s\S]*return \[\];\s*\}\s*\}/);
  });
});

describe('a new inventory in git needs the repositories', () => {
  it('is offered only to a user who may open the repositories', () => {
    const allowed = designer.slice(designer.indexOf('const canCreateInventories'));
    expect(allowed.slice(0, allowed.indexOf(';\n'))).toMatch(
      /canDesignFiles\('inventories'\) && mayOpen\('\/settings\/repositories', store\.profile\?\.options\)/,
    );
  });

  it('mounts the repositories dialog only for that user, over the push dialog', () => {
    expect(designer).toMatch(
      /<div v-if="canCreateRepositories && pushTarget" class="af-nested-dialogs">\s*<AppAdminMulti\s+ref="repoDialog"/,
    );
    const allowed = designer.slice(designer.indexOf('const canCreateRepositories'));
    expect(allowed.slice(0, allowed.indexOf(';\n'))).toMatch(
      /mayOpen\('\/settings\/repositories', store\.profile\?\.options\)/,
    );
  });

  it('makes a new inventory local for every designer ; its Push to a repository needs the repositories', () => {
    // the toolbar's New and the explorer's own button : on without the repositories
    const actions = designer.slice(designer.indexOf("key: 'newFile',"));
    expect(actions.slice(0, actions.indexOf('},'))).toMatch(/disabled: f\.busy \|\| readOnly,/);
    expect(files).toMatch(/v-if="!readOnly && isInventories"/);
    const start = files.slice(files.indexOf('function startCreate'));
    expect(start.slice(0, start.indexOf('\n}\n'))).toMatch(/creating\.value = \{ kind, name: '' \};/);
    // the Push of a local inventory : off without the repositories, and New repository only for them
    const push = designer.slice(designer.indexOf('run: pushLocalFiles,'));
    expect(push.slice(0, push.indexOf('},'))).toMatch(/inventories && !canCreateInventories\.value/);
    const local = designer.slice(designer.indexOf('function pushLocalFiles'));
    expect(local.slice(0, local.indexOf('\n}\n'))).toMatch(
      /canCreate: section === 'Inventories' \? canCreateInventories\.value : canCreateRepositories\.value/,
    );
    // New folder and New file (the explorer's, AppFileExplorer) show beside it, greyed out until an
    // inventory is selected ; they make theirs in it, the path typed relative to it
    expect(files).toMatch(/:newFolder="!readOnly"/);
    expect(files).toMatch(/:newFile="!readOnly"/);
    expect(files).toMatch(
      /:newDisabled="isInventories && !selectedInventory \? t\('designer\.files\.selectInventoryFirst'\) : ''"/,
    );
    expect(start.slice(0, start.indexOf('\n}\n'))).toMatch(
      /if \(!selectedInventory\.value\) return;\s+creating\.value = \{ kind, path: '', inventory: selectedInventory\.value \};/,
    );
    const create = files.slice(files.indexOf('async function create()'));
    expect(create.slice(0, create.indexOf('\n}\n'))).toMatch(/c\.inventory \? inInventory\(c\.inventory, c\.path\)/);
  });

  it("puts the section's own header buttons (New inventory) after New folder and New file", () => {
    const explorer = read('src/components/AppFileExplorer.vue');
    const header = explorer.slice(explorer.indexOf('<template>'), explorer.indexOf('tree-search-bar'));
    expect(header.indexOf('<slot name="actions" />')).toBeGreaterThan(header.indexOf("clickNew('newFile')"));
    expect(header.indexOf("clickNew('newFile')")).toBeGreaterThan(header.indexOf("clickNew('newFolder')"));
    // a New that waits : greyed out, its tooltip the reason, a click emits nothing
    expect(explorer).toMatch(/:title="newDisabled \|\| t\('designer\.newFile'\)"/);
    const click = explorer.slice(explorer.indexOf('function clickNew'));
    expect(click.slice(0, click.indexOf('\n}\n'))).toMatch(/if \(props\.newDisabled\) return;\s+emit\(name\);/);
  });
});
