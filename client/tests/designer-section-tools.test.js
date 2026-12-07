// Format, Diff, Download and Revert : one interface for every designer section.
//
// The designer's toolbar wrote each of them once per section (editorFormat, editorDiff,
// downloadYaml, editorRevert, each branching on the section shown). Every section component now
// exposes the same tools (composables/useSectionTools.js) and the toolbar calls the shown one's.
import { describe, it, expect, vi } from 'vitest';
import { ref } from 'vue';
import { useSectionTools, formatYaml } from '@/composables/useSectionTools';
import { readSource, fnBody } from './designerSource';

describe('useSectionTools', () => {
  it('Format lays out the text, and leaves a text that does not read', () => {
    const text = ref('a:   1\nb: [1,2]\n');
    const tools = useSectionTools({
      getText: () => text.value,
      setText: (v) => (text.value = v),
      diffTexts: () => null,
      downloadFile: () => null,
      revert: () => {},
      canFormat: () => true,
      canDiff: () => false,
      canDownload: () => false,
      canRevert: () => false,
    });
    tools.format();
    expect(text.value).toBe('a: 1\nb:\n  - 1\n  - 2\n');
    text.value = 'a: [';
    tools.format();
    expect(text.value).toBe('a: [');
    expect(formatYaml('a: [')).toBeNull();
  });

  it('without setText Format changes nothing', () => {
    const text = ref('a:   1\n');
    const tools = useSectionTools({
      getText: () => text.value,
      diffTexts: () => null,
      downloadFile: () => null,
      revert: () => {},
      canFormat: () => true,
      canDiff: () => true,
      canDownload: () => true,
      canRevert: () => true,
    });
    tools.format();
    expect(text.value).toBe('a:   1\n');
  });

  it('its flags follow what the section says, Diff gives the texts, Revert runs its own', () => {
    const dirty = ref(false);
    const revert = vi.fn();
    const tools = useSectionTools({
      getText: () => 'x',
      diffTexts: () => ({ saved: 'a', current: 'b' }),
      downloadFile: () => null,
      revert,
      canFormat: () => true,
      canDiff: () => dirty.value,
      canDownload: () => true,
      canRevert: () => dirty.value,
    });
    expect(tools.canDiff).toBe(false);
    dirty.value = true;
    expect(tools.canDiff).toBe(true);
    expect(tools.canRevert).toBe(true);
    expect(tools.diff()).toEqual({ saved: 'a', current: 'b' });
    tools.revert();
    expect(revert).toHaveBeenCalledOnce();
  });
});

describe('every section exposes its tools, the toolbar calls the shown one', () => {
  it('each section component builds its tools and exposes them', () => {
    for (const file of [
      'components/AppFormsSection.vue',
      'components/AppKeySection.vue',
      'components/AppProjectFiles.vue',
      'components/AppRteImages.vue',
    ]) {
      const text = readSource(file);
      expect(text, file).toMatch(/const tools = useSectionTools\(\{/);
      expect(text, file).toMatch(/defineExpose\(\{[^]*?\btools\b/);
    }
    // the categories and the constants : their files' own (AppKeySection)
    for (const file of ['components/AppCategoriesSection.vue', 'components/AppConstantsSection.vue']) {
      expect(readSource(file), file).toMatch(/const tools = computed\(\(\) => keySection\.value\?\.tools\);/);
    }
  });

  it('the toolbar takes the four from the section shown, without asking which', () => {
    const page = readSource('pages/designer.vue');
    for (const gone of [
      'function editorFormat',
      'function editorDiff',
      'function editorRevert',
      'function downloadYaml',
    ])
      expect(page).not.toContain(gone);
    const bar = fnBody(page, 'const toolbarActions = computed(');
    expect(bar).toContain('activeSection.value?.tools');
    expect(bar).not.toMatch(/currentTab|RTE_SECTIONS|FILE_SECTIONS/);
    for (const key of ['format', 'diff', 'download', 'revert']) expect(bar).toContain(`key: '${key}'`);
    // the section actions no longer list them
    const own = fnBody(page, 'function sectionActions(');
    expect(own).not.toMatch(/key: '(format|diff|download|revert)'/);
    // nor does the execution environments' own list
    expect(readSource('components/AppRteImages.vue')).not.toMatch(/key: 'revert'/);
  });
});
