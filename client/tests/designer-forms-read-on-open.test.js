// The Designer reads the forms one file at a time (composables/useDesignerConfig.js) : it opens on
// an index of the forms, reads a file whole when one of its forms is opened, and a save sends the
// files read only, naming them, so the server keeps every other file as it is.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref, effectScope, nextTick } from 'vue';
import YAML from 'yaml';

// ─── the server, faked ───────────────────────────────────────────────────────────────────────────
const disk = {
  'ops.yaml': [
    { name: 'Deploy', type: 'ansible', icon: 'rocket', fields: [{ name: 'host', type: 'list', subform: 'Host' }] },
    { name: 'Restart', type: 'ansible', icon: 'redo', fields: [] },
  ],
  'shared.yaml': [{ name: 'Host', type: 'subform', fields: [{ name: 'fqdn', type: 'text' }] }],
  'other.yaml': [{ name: 'Other', type: 'ansible', icon: 'cube', fields: [] }],
};
const summary = (f, source) => ({ summary: true, name: f.name, type: f.type, icon: f.icon, source });
const index = () => ({
  categories: [{ name: 'Default', icon: 'bars' }],
  roles: [],
  constants: {},
  forms: Object.entries(disk).flatMap(([source, list]) => list.map((f) => summary(f, source))),
  fileHashes: Object.fromEntries(Object.keys(disk).map((s) => [`\0${s}`, `hash-${s}`])),
});
const Form = {
  loadAll: vi.fn(async () => index()),
  loadFile: vi.fn(async (repository, source) => ({
    forms: disk[source].map((f) => ({ ...structuredClone(f), source })),
    hash: `hash-${source}`,
  })),
  save: vi.fn(async () => true),
};
vi.mock('@/lib/Form', () => ({ default: Form }));
vi.mock('@/lib/Backup', () => ({ default: { load: vi.fn(async () => []) } }));
vi.mock('axios', () => ({
  default: { get: vi.fn(async () => ({ data: {} })), post: vi.fn(async () => ({ data: {} })) },
}));
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock('vue-i18n', async (original) => ({ ...(await original()), useI18n: () => ({ t: (k) => k }) }));
vi.mock('@/stores/app', () => ({ useAppStore: () => ({ profile: { options: {} }, version: '7.11.0' }) }));
const loadKeyFiles = vi.fn(async () => {});
vi.mock('@/composables/useKeyFiles', () => ({
  useKeyFiles: () => ({
    keyInfo: ref({}),
    keyBuffers: ref({ categories: {}, constants: {} }),
    keySelected: ref({}),
    keyRaw: ref({}),
    keyRead: ref({}),
    keySplit: () => false,
    loadKeyFiles,
    saveKeyTexts: vi.fn(async () => ({})),
    withWrittenTexts: vi.fn(),
    fileTextMessage: vi.fn(),
    confirmKeyRemovals: vi.fn(async () => true),
    keyHomes: () => ({}),
    keyFileTexts: () => ({}),
    savedHomes: () => undefined,
  }),
}));

const { useDesignerConfig } = await import('@/composables/useDesignerConfig.js');

/** The designer's configuration, made as the page makes it, its lock ours. */
function makeDesigner(currentTab = ref('Forms')) {
  const scope = effectScope();
  const config = scope.run(() =>
    useDesignerConfig({
      lock: ref({ match: true }),
      currentTab,
      action: ref(null),
      nextAction: ref(null),
      resetAction: () => {},
      showWarnings: ref(false),
      loadLock: async () => {},
      openPushTarget: () => {},
      canCreateRepositories: ref(false),
      addressedForm: () => null,
    }),
  );
  return config;
}

/** The id of a form, by its name. */
const idOf = (d, name) => d.idmapping.value.find((m) => m.name === name)?.id;
/** Lets the reads started by a watcher settle. */
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await nextTick();
    await new Promise((r) => setTimeout(r, 0));
  }
};

describe('the Designer reads a forms file when one of its forms is opened', () => {
  beforeEach(() => {
    Form.loadAll.mockClear();
    Form.loadFile.mockClear();
    Form.save.mockClear();
    loadKeyFiles.mockClear();
  });

  it('opens on the index : every form in the tree, only the first one read with its subforms', async () => {
    const d = makeDesigner();
    await d.loadForms();
    expect(Form.loadAll).toHaveBeenCalledWith(true);
    expect(d.idmapping.value.map((m) => m.name).sort()).toEqual(['Deploy', 'Host', 'Other', 'Restart']);
    // the first form shown (ops.yaml's Deploy) and the subform it uses (shared.yaml)
    expect(Form.loadFile.mock.calls.map((c) => c[1]).sort()).toEqual(['ops.yaml', 'shared.yaml']);
    expect(d.isFormRead(idOf(d, 'Other'))).toBe(false);
    expect(d.isDirty.value).toBe(false);
  });

  it('opening a form reads its file, and reading it is never a change', async () => {
    const d = makeDesigner();
    await d.loadForms();
    d.currentForm.value = idOf(d, 'Other');
    await settle();
    expect(Form.loadFile.mock.calls.map((c) => c[1])).toContain('other.yaml');
    expect(YAML.parse(d.forms.value[idOf(d, 'Other')]).icon).toBe('cube');
    expect(d.isDirty.value).toBe(false);
  });

  it('a file read while another has unsaved changes keeps those changes, and adds none', async () => {
    const d = makeDesigner();
    await d.loadForms();
    const deploy = idOf(d, 'Deploy');
    d.forms.value[deploy] = d.forms.value[deploy].replace('icon: rocket', 'icon: plane');
    expect(d.isDirty.value).toBe(true);
    await d.ensureFormsRead([idOf(d, 'Other')]);
    expect(d.isDirty.value).toBe(true);
    // putting the edit back : nothing left to save
    d.forms.value[deploy] = d.forms.value[deploy].replace('icon: plane', 'icon: rocket');
    expect(d.isDirty.value).toBe(false);
  });

  it('a save sends the forms of the files read only, names those files, and their hashes', async () => {
    const d = makeDesigner();
    await d.loadForms();
    const deploy = idOf(d, 'Deploy');
    d.forms.value[deploy] = d.forms.value[deploy].replace('icon: rocket', 'icon: plane');
    await d.saveForms();
    expect(Form.save).toHaveBeenCalledTimes(1);
    const [doc, , hashes, files] = Form.save.mock.calls[0];
    const sent = YAML.parse(doc)
      .forms.map((f) => f.name)
      .sort();
    expect(sent).toEqual(['Deploy', 'Host', 'Restart']);
    expect(files.map((f) => f.source).sort()).toEqual(['ops.yaml', 'shared.yaml']);
    expect(Object.keys(hashes).sort()).toEqual(['\0ops.yaml', '\0shared.yaml']);
  });

  it('the files of the categories and the constants are read when their section is entered', async () => {
    const tab = ref('Forms');
    const d = makeDesigner(tab);
    await d.loadForms();
    expect(loadKeyFiles).not.toHaveBeenCalled();
    tab.value = 'Categories';
    await settle();
    expect(loadKeyFiles).toHaveBeenCalledTimes(1);
    expect(d.keyFilesRead.value).toBe(true);
    expect(d.isDirty.value).toBe(false);
    // once : the Constants share the read
    tab.value = 'Constants';
    await settle();
    expect(loadKeyFiles).toHaveBeenCalledTimes(1);
  });
});

describe('a forms file that is a ytt template (templatedFiles)', () => {
  it('shows its forms read only, the other files stay editable', async () => {
    Form.loadAll.mockImplementationOnce(async () => ({ ...index(), templatedFiles: ['\0other.yaml'] }));
    const d = makeDesigner();
    await d.loadForms();
    expect(d.isFormTemplated(idOf(d, 'Other'))).toBe(true);
    expect(d.isFormTemplated(idOf(d, 'Deploy'))).toBe(false);
    d.currentForm.value = idOf(d, 'Deploy');
    await settle();
    expect(d.formReadOnly.value).toBe(false);
    d.currentForm.value = idOf(d, 'Other');
    await settle();
    // read whole when it is opened, and still read only
    expect(d.isFormRead(idOf(d, 'Other'))).toBe(true);
    expect(d.formReadOnly.value).toBe(true);
    // the designer itself is not
    expect(d.busyOrTemplated.value).toBe(false);
  });
});
