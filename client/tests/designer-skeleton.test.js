// The designer's sections while they first load : their toolbar, editor and file explorer as grey
// placeholders (AppSkeleton's 'section' shape), the same from the start-up screen to the section's
// own first read ; their empty state only once a load gave nothing ; a reload keeps what shows.
// Read from the sources, as the other designer tests.
import { describe, it, expect } from 'vitest';
import { pageSkeleton } from '@/lib/pageSkeleton';
import { fnBody, readSource } from './designerSource';

const page = readSource('pages/designer.vue');
const files = readSource('components/AppProjectFiles.vue');
const rte = readSource('components/AppRteImages.vue');
const config = readSource('composables/useDesignerConfig.js');
const skeleton = readSource('components/AppSkeleton.vue');

describe('a designer section while it first loads', () => {
  it('draws its toolbar, its editor and its explorer as placeholders', () => {
    expect(skeleton).toMatch(/<template v-else-if="shape === 'section'">/);
    expect(skeleton).toMatch(/<div v-if="toolbar" class="af-sk-section-bar">/);
    expect(skeleton).toMatch(/:style="\{ gridTemplateColumns: sectionColumns \}"/);
    expect(skeleton).toMatch(/<div v-if="!explorerFolded" class="af-sk-section-tree">/);
  });

  it('shows the same placeholders from the start-up screen on', () => {
    const t = (k) => k;
    const look = pageSkeleton('/designer/forms', { t, locale: 'en' }, {});
    expect(look.parts).toEqual([{ shape: 'section', count: 40, toolbar: true }]);
    expect(readSource('components/AppPageSkeleton.vue')).toContain(':toolbar="!!part.toolbar"');
  });

  it('the designer shows them while it reads its lock and its configuration, at the explorer width', () => {
    const shown = page.match(/<AppSkeleton\s+v-(?:else-)?if="[^"]*"\s+shape="section"[^>]*>/g) || [];
    expect(shown).toHaveLength(2);
    shown.forEach((s) => expect(s).toMatch(/toolbar\s+:columns="explorerColumns\(treeWidthPct\)"/));
    expect(page).not.toMatch(/shape="editor"/);
  });

  it('a files section and the runtime environments show them until their first load is done', () => {
    for (const [name, src] of [
      ['AppProjectFiles', files],
      ['AppRteImages', rte],
    ]) {
      expect(src, name).toMatch(/<AppSkeleton v-if="!firstLoaded" shape="section"/);
      expect(src, name).toMatch(/<div v-else class="af-files"/);
      // done once the list is read and the first item opened
      const load = fnBody(src, 'async function loadAndOpen()');
      expect(load.indexOf('firstLoaded.value = true'), name).toBeGreaterThan(load.indexOf('openFirstExplorerItem('));
    }
    // another kind of file is a first load of its own
    expect(files).toMatch(/firstLoaded\.value = false;\s+loadAndOpen\(\);/);
  });
});

describe('a reload keeps what shows', () => {
  it('a files section reads its file again without closing it first', () => {
    const reload = fnBody(files, 'async function reload()');
    expect(reload).not.toMatch(/selected\.value = ''/);
    expect(reload).not.toMatch(/content\.value = /);
    expect(reload).toMatch(/if \(path && selected\.value === path\) await readFile\(path\);/);
  });

  it('the configuration empties no text before the new one comes', () => {
    expect(fnBody(config, 'async function reloadFromDisk()')).not.toMatch(/\.value = /);
    const load = fnBody(config, 'async function loadForms()');
    // the forms take the place of those on screen once the key files are read, all at once
    expect(load.indexOf('forms.value = nextForms;')).toBeGreaterThan(load.indexOf('await loadKeyFiles();'));
    expect(load).not.toMatch(/forms\.value = \{\};/);
    expect(load).toMatch(/constants\.value = formConfig\.constants \? YAML\.stringify\(formConfig\.constants\) : '';/);
  });
});
