// The EE images' YAML tab dialogs : each sets or adds its part of an image's draft.
import { describe, it, expect } from 'vitest';
import {
  withLines,
  applyRteInsert,
  collectionsDraft,
  collectionsOf,
  rteListIn,
  rteEntryLine,
  withImageFields,
} from '@/lib/eeImageEdit';
import { DESIGNER_ACTIONS } from '@/config/designerActions';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');

const TABLE = { 2.18: ['3.11', '3.12', '3.13'], 2.22: ['3.13', '3.14'] };
const fit = {
  fits: (v, p) => !v || !TABLE[v] || TABLE[v].includes(p),
  newestFor: (p) =>
    Object.keys(TABLE)
      .filter((r) => TABLE[r].includes(p))
      .sort()
      .reverse()[0] || '',
};
const draft = () => ({
  python: '3.13',
  ansible_core: '2.18',
  collections: [{ name: 'netapp.ontap', version: '' }],
  python_packages: 'netapp-lib',
  os_packages: 'sshpass',
  registry_name: '',
  registry_path: '',
  sign: false,
  sign_credential: '',
});

describe('the EE images YAML tab dialogs', () => {
  it('Python leads : an ansible-core that does not run on it takes the newest that does', () => {
    const d = draft();
    applyRteInsert(d, 'rtePython', { python: '3.14' }, fit);
    expect([d.python, d.ansible_core]).toEqual(['3.14', '2.22']);
    applyRteInsert(d, 'rtePython', { python: '3.13' }, fit);
    expect(d.ansible_core).toBe('2.22');
    applyRteInsert(d, 'rteCore', { core: '2.18' }, fit);
    expect(d.ansible_core).toBe('2.18');
  });

  it('a collection added once, its version set ; a name that is no namespace.name refused', () => {
    const d = draft();
    expect(applyRteInsert(d, 'rteCollection', { name: 'community.vmware', version: '5.7.0' }, fit)).toBe('');
    expect(applyRteInsert(d, 'rteCollection', { name: ' netapp.ontap ', version: '23.1.0' }, fit)).toBe('');
    expect(d.collections).toEqual([
      { name: 'netapp.ontap', version: '23.1.0' },
      { name: 'community.vmware', version: '5.7.0' },
    ]);
    expect(applyRteInsert(d, 'rteCollection', { name: 'vmware' }, fit)).toBe('collectionName');
    expect(d.collections).toHaveLength(2);
  });

  it('packages added each once : python ones by line, OS ones by line, space or comma', () => {
    expect(withLines('a\nb', 'b\nc', /\r?\n/)).toBe('a\nb\nc');
    const d = draft();
    applyRteInsert(d, 'rtePythonPackages', { packages: 'netapp-lib\nnetapp-ontap==9.16.1.0' }, fit);
    expect(d.python_packages).toBe('netapp-lib\nnetapp-ontap==9.16.1.0');
    applyRteInsert(d, 'rteOsPackages', { packages: 'sshpass, git curl' }, fit);
    expect(d.os_packages).toBe('sshpass\ngit\ncurl');
  });

  it('the registry by name with the path, and the signing key ; none : not signed', () => {
    const d = draft();
    applyRteInsert(d, 'rteRegistry', { registry: 'ghcr', path: ' af/rte-netapp ' }, fit);
    expect([d.registry_name, d.registry_path]).toEqual(['ghcr', 'af/rte-netapp']);
    applyRteInsert(d, 'rteSigning', { signing: 'cosign-key' }, fit);
    expect([d.sign, d.sign_credential]).toEqual([true, 'cosign-key']);
    applyRteInsert(d, 'rteSigning', { signing: '' }, fit);
    expect(d.sign).toBe(false);
  });

  it('each dialog a toolbar action of the YAML tab, with its texts in every language', async () => {
    const keys = [
      'rtePython',
      'rteCore',
      'rteCollection',
      'rtePythonPackages',
      'rteOsPackages',
      'rteRegistry',
      'rteSigning',
    ];
    const page = readFileSync(path.join(SRC, 'components/AppEeImages.vue'), 'utf8');
    for (const k of keys) {
      expect(DESIGNER_ACTIONS[k], k).toBeTruthy();
      expect(page).toContain(`'${k}'`);
    }
    expect(page).toMatch(/show: props\.view === 'yaml'/);
    for (const lang of ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl']) {
      const rte = (await import(`../src/locales/${lang}.js`)).default.designer.rte;
      for (const k of keys) expect(rte[DESIGNER_ACTIONS[k].title.split('.').pop()], `${lang} ${k}`).toBeTruthy();
      for (const k of ['fixYamlFirst', 'collectionName', 'signingHelp', 'registryPath'])
        expect(rte[k], `${lang} ${k}`).toBeTruthy();
    }
  });
});

// ===========================================================================
// the file open, edited whole : its runner_execution_environments: list (runner_rte: in a file of
// before 7.10.0), an image written back into its entry
// ===========================================================================

describe('the file of the images, as its YAML tab edits it whole', () => {
  const FILE =
    '# the infra team\'s images\nrunner_rte:\n  # vmware\n  - name: rte-vmware\n    python: "3.14" # the newest\n    os_packages:\n      - sshpass\n\n  # netapp\n  - name: rte-netapp\n    python: "3.13"\n';

  it('reads its list ; a text that does not read, or gives no list, said', () => {
    expect(rteListIn(FILE).list.map((e) => e.name)).toEqual(['rte-vmware', 'rte-netapp']);
    expect(rteListIn('runner_rte: [').error).toBeTruthy();
    expect(rteListIn('other: 1\n').notList).toBe(true);
  });

  it('a field changed in the Visual tab : only it written, every comment of the file kept', () => {
    const before = { name: 'rte-netapp', python: '3.13' };
    const now = { name: 'rte-netapp', python: '3.13', description: 'NetApp' };
    const next = withImageFields(FILE, 1, before, now);
    expect(next).toContain("# the infra team's images");
    expect(next).toContain('# vmware');
    expect(next).toContain('# the newest');
    expect(next).toContain('# netapp');
    expect(rteListIn(next).list[1]).toEqual({ name: 'rte-netapp', python: '3.13', description: 'NetApp' });
    // the other image as it was
    expect(rteListIn(next).list[0]).toEqual(rteListIn(FILE).list[0]);
  });

  it('nothing changed : the text as it is, byte for byte ; no such entry : null', () => {
    const image = { name: 'rte-vmware', python: '3.14' };
    expect(withImageFields(FILE, 0, image, { ...image })).toBe(FILE);
    expect(withImageFields(FILE, 5, image, { ...image, python: '3.13' })).toBeNull();
    expect(withImageFields('runner_rte: [', 0, image, image)).toBeNull();
  });

  it('a field gone : taken out of its entry', () => {
    const before = { name: 'rte-vmware', python: '3.14', os_packages: ['sshpass'] };
    const next = withImageFields(FILE, 0, before, { name: 'rte-vmware', python: '3.14' });
    expect(rteListIn(next).list[0]).toEqual({ name: 'rte-vmware', python: '3.14' });
  });

  it('a file of before 7.10.0 (runner_rte:) : read, and its key renamed by a change, comments kept', () => {
    const renamed = FILE.replace('runner_rte:', 'runner_execution_environments:');
    expect(rteListIn(renamed).list.map((e) => e.name)).toEqual(['rte-vmware', 'rte-netapp']);
    const before = { name: 'rte-netapp', python: '3.13' };
    const next = withImageFields(FILE, 1, before, { ...before, description: 'NetApp' });
    expect(next).toContain("# the infra team's images\nrunner_execution_environments:\n  # vmware\n");
    expect(next).not.toContain('runner_rte');
    expect(rteListIn(next).list[1].description).toBe('NetApp');
    // nothing changed : not renamed, the text as it is
    expect(withImageFields(FILE, 1, before, { ...before })).toBe(FILE);
  });

  it("the line an image's entry starts on : the YAML tab's cursor", () => {
    expect(rteEntryLine(FILE, 0)).toBe(4);
    expect(rteEntryLine(FILE, 1)).toBe(10);
    expect(rteEntryLine(FILE, 2)).toBe(0);
  });
});

describe('the keys of a collection the Visual tab does not show (its source)', () => {
  const LIST = [
    { name: 'my_company.tools', version: '1.2.0', source: 'https://hub.example.com/api/galaxy/', type: 'galaxy' },
    'community.general',
  ];

  it('stay as they were read, whatever collection is changed, added or removed', () => {
    const d = { collections: collectionsDraft(LIST) };
    expect(collectionsOf(d.collections)).toEqual([LIST[0], { name: 'community.general' }]);
    d.collections[1].version = '9.0.0';
    applyRteInsert(d, 'rteCollection', { name: 'netapp.ontap', version: '' }, fit);
    applyRteInsert(d, 'rteCollection', { name: 'my_company.tools', version: '1.3.0' }, fit);
    // a row added and left empty is no collection
    d.collections.push({ name: '', version: '' });
    expect(collectionsOf(d.collections)).toEqual([
      { ...LIST[0], version: '1.3.0' },
      { name: 'community.general', version: '9.0.0' },
      { name: 'netapp.ontap' },
    ]);
    d.collections.splice(1, 1);
    expect(collectionsOf(d.collections)[0].source).toBe(LIST[0].source);
  });

  it('are in the file written back', () => {
    const file = `runner_execution_environments:\n  - name: tools\n    ansible_collections:\n      - name: my_company.tools\n        source: https://hub.example.com/api/galaxy/\n      - name: community.general\n`;
    const entry = rteListIn(file).list[0];
    const rows = collectionsDraft(entry.ansible_collections);
    const before = { name: 'tools', ansible_collections: collectionsOf(rows) };
    rows[1].version = '9.0.0';
    const next = withImageFields(file, 0, before, { name: 'tools', ansible_collections: collectionsOf(rows) });
    expect(rteListIn(next).list[0].ansible_collections).toEqual([
      { name: 'my_company.tools', source: 'https://hub.example.com/api/galaxy/' },
      { name: 'community.general', version: '9.0.0' },
    ]);
  });

  it('are kept by the editor : its draft and its definition go through both', () => {
    const src = readFileSync(path.join(SRC, 'components/AppEeImages.vue'), 'utf8');
    expect(src).toContain('collections: collectionsDraft(image.ansible_collections)');
    expect(src).toContain('collectionsOf(d.collections)');
  });
});
