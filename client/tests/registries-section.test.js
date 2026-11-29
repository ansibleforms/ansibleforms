// Settings > Connections > Registries : the container registries the runtime environments are
// pushed to and pulled from (a definition's registry: names one). A registry is a record of its own
// (/api/v2/registry) : its name, what it is, its address, whether its certificate is checked, and
// the credential of type registry it signs in with, none for a public registry.
//
// What is pinned here : its place in the menu (right after Repositories) and in the header search,
// the same role options as Credentials on its routes, its columns, its dialog and credential
// picker, its Skip TLS check switch (tls_verify the other way round), its page (Test connection,
// Used by, Delete, Save), the Designer's Registry picker and its texts in every language.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import TokenStorage from '@/lib/TokenStorage';
import router, { permissionGuard } from '@/router';
import { routePermission, mayOpen } from '@/lib/routePermission';
import { settingsMenu } from '@/lib/settingsMenu';
import { searchPages } from '@/config/searchPages';
import { recordButtons, rememberRows } from '@/lib/recordButtons';
import { forgetMenus } from '@/lib/menuMemory';
import getSettings, { isRegistryCredential, REGISTRIES_PATH } from '@/config/settings';
import { registryImageRows } from '@/lib/formUseRows';
import { toForm, toApi, shownValue } from '@/lib/invertedFields';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
// the keys themselves : what a text is, not how it reads
const t = (key, values) => (values ? `${key}:${Object.values(values).join(',')}` : key);
const all = getSettings(t);
const registries = all.registries;

// ------------------------------------------------------------------
// the menu and the header search
// ------------------------------------------------------------------
describe('the Registries entry', () => {
  it('is in Connections : Repositories, Registries, Credentials, Secret stores, Databases, Runners', () => {
    const connections = settingsMenu(t).find((s) => s.title === 'sidebar.sections.connections');
    const links = connections.items.map((i) => i.link);
    expect(links.slice(0, 6)).toEqual([
      '/settings/repositories',
      REGISTRIES_PATH,
      '/settings/credentials',
      '/settings/secret-stores',
      '/settings/databases',
      '/settings/runners',
    ]);
  });

  it('has the warehouse icon, as the Designer gives a registry, and its own title', () => {
    const entry = settingsMenu(t)
      .flatMap((s) => s.items)
      .find((i) => i.link === REGISTRIES_PATH);
    expect(entry).toMatchObject({ title: 'sidebar.registries', icon: 'warehouse' });
  });

  it('is found by the header search, between Repositories and Credentials', () => {
    const links = searchPages(t, { showConnectionsSettings: true }).map((p) => p.link);
    expect(links.indexOf(REGISTRIES_PATH)).toBe(links.indexOf('/settings/repositories') + 1);
    expect(links.indexOf(REGISTRIES_PATH)).toBe(links.indexOf('/settings/credentials') - 1);
  });
});

// ------------------------------------------------------------------
// the routes : the credentials' role options
// ------------------------------------------------------------------
describe('the Registries routes', () => {
  // the signed-in user's role options, as the guard reads them from the token
  const as = (options) => {
    vi.spyOn(TokenStorage, 'isAuthenticated').mockReturnValue(true);
    vi.spyOn(TokenStorage, 'getPayload').mockReturnValue({ user: { username: 'u', options } });
  };

  it('need what Credentials needs, the list and a registry page alike', () => {
    const credentialsPermission = routePermission('/settings/credentials');
    expect(routePermission(REGISTRIES_PATH)).toEqual(credentialsPermission);
    expect(routePermission(`${REGISTRIES_PATH}/3`)).toEqual(credentialsPermission);
    expect(routePermission(`${REGISTRIES_PATH}/3/used-by`)).toEqual(credentialsPermission);
  });

  it('open pages of their own', () => {
    const list = router.resolve(REGISTRIES_PATH);
    const page = router.resolve(`${REGISTRIES_PATH}/3/used-by`);
    expect(list.matched[0].components.default).not.toBe(
      router.resolve('/settings/databases').matched[0].components.default,
    );
    expect(page.params).toMatchObject({ id: '3', tab: 'used-by' });
  });

  it('show in the menu to a user with one of those options only', () => {
    expect(mayOpen(REGISTRIES_PATH, { showConnectionsSettings: true })).toBe(true);
    expect(mayOpen(REGISTRIES_PATH, { showSettings: true })).toBe(true);
    expect(mayOpen(REGISTRIES_PATH, { showJobs: true })).toBe(false);
  });

  it('send a user without them home ; with one, the page opens', async () => {
    const page = router.resolve(`${REGISTRIES_PATH}/3`);
    as({ showJobs: true });
    expect(await permissionGuard(page)).toEqual({ name: '/' });
    as({ showConnectionsSettings: true });
    expect(await permissionGuard(page)).toBe(true);
    vi.restoreAllMocks();
  });
});

// ------------------------------------------------------------------
// the list
// ------------------------------------------------------------------
describe('the Registries list', () => {
  it('reads its own api, and tests a row with its check', () => {
    expect(registries.type).toBe('registry');
    expect(read('src/pages/admin/registries.vue')).toMatch(/\/api\/v2\/registry\/\$\{item\.id\}\/check/);
  });

  it('has its columns in their order : Used by in the column picker, never a password', () => {
    const columns = registries.fields.filter((f) => !f.noTable);
    expect(columns.map((f) => f.key)).toEqual(['id', 'name', 'description', 'url', 'credential', 'used_by_count']);
    expect(columns.filter((f) => !f.hidden).map((f) => f.key)).toEqual(['name', 'description', 'url', 'credential']);
    expect(registries.fields.some((f) => /password|user|secret|token/.test(f.key))).toBe(false);
  });

  it('shows a public one without a credential as a dash, and escapes a cell', () => {
    const field = (key) => registries.fields.find((f) => f.key === key);
    expect(field('credential').render('')).toBe('–');
    expect(field('credential').render('ghcr-login')).toBe('ghcr-login');
    expect(field('url').render('<b>x</b>')).toBe('&lt;b&gt;x&lt;/b&gt;');
  });

  it('opens a row on its page, and sends nothing of its Used by back', () => {
    expect(registries.openPage({ id: 7 })).toBe('/settings/registries/7');
    const saved = registries.beforeSave({ name: 'x', url: 'ghcr.io', used_by: [{ name: 'a' }], used_by_count: 2 });
    expect(saved).toEqual({ name: 'x', url: 'ghcr.io' });
  });
});

// ------------------------------------------------------------------
// the dialog and its credential picker
// ------------------------------------------------------------------
describe("a registry's dialog", () => {
  const inputs = registries.fields.filter((f) => !f.noInput);
  const credential = registries.fields.find((f) => f.key === 'credential');

  it('asks its name, its description, its address, Skip TLS check and its credential', () => {
    expect(inputs.map((f) => f.key)).toEqual(['name', 'description', 'url', 'tls_verify', 'credential']);
    expect(registries.fields.find((f) => f.key === 'url').required).toBe(true);
    // a public registry needs none
    expect(credential.required).toBe(false);
    // a description is never required
    expect(registries.fields.find((f) => f.key === 'description').required).toBe(false);
  });

  it('is a wizard : the registry, where it is, then its credential', () => {
    expect(registries.steps.map((s) => s.key)).toEqual(['registry', 'connection', 'credentials']);
    expect(registries.steps[2].label).toBe(all.databases.steps[1].label);
    const stepOf = (key) => inputs.find((f) => f.key === key).step;
    expect(['name', 'description'].map(stepOf)).toEqual(['registry', 'registry']);
    expect(['url', 'tls_verify'].map(stepOf)).toEqual(['connection', 'connection']);
    expect(credential.step).toBe('credentials');
  });

  it('puts Name, Description, Address and Skip TLS check on Details, its credential on a tab of its own', () => {
    const details = inputs.filter((f) => f.tab === 'details').sort((a, b) => a.line - b.line);
    expect(details.map((f) => f.key)).toEqual(['name', 'description', 'url', 'tls_verify']);
    expect(credential.tab).toBe('credential');
    const page = read('src/pages/admin/registry.vue');
    expect(page).toMatch(/\{ key: 'details'[^\n]*\n[^\n]*\n\s*\{ key: 'credential'[^\n]*\n\s*\{ key: 'used-by'/);
    expect(page).toMatch(/\{ key: 'credential', label: t\('settings\.runners\.stepAuth'\)/);
    expect(page).toMatch(/wideTabs: \['details', 'credential'\]/);
  });

  it('offers the registry credentials only, with Add credential of type registry', () => {
    const choices = [
      { name: 'ghcr', credential_type: 'registry' },
      { name: 'cmdb', credential_type: 'database' },
      { name: 'old', is_database: 0 },
    ];
    expect(choices.filter((c) => credential.choicesWhen(c)).map((c) => c.name)).toEqual(['ghcr']);
    expect(choices.filter((c) => credential.valuesFrom.filter(c)).map((c) => c.name)).toEqual(['ghcr']);
    expect(isRegistryCredential({ credential_type: 'ssh' })).toBe(false);
    expect(credential.createWith).toBe('credentials');
    expect(credential.createDefaults).toEqual({ credential_type: 'registry' });
  });
});

// ------------------------------------------------------------------
// Skip TLS check : tls_verify the other way round
// ------------------------------------------------------------------
describe('Skip TLS check', () => {
  const fields = registries.fields;

  it('is a switch shown the other way round from tls_verify', () => {
    const field = fields.find((f) => f.key === 'tls_verify');
    expect(field).toMatchObject({ type: 'checkbox', inverted: true, label: 'settings.registries.skipTls' });
  });

  it('is off for a registry whose certificate is checked, and for a new one', () => {
    expect(shownValue(1)).toBe(false);
    expect(shownValue(0)).toBe(true);
    expect(shownValue(undefined)).toBe(false);
    expect(toForm(fields, { name: 'r', tls_verify: 0 })).toEqual({ name: 'r', tls_verify: true });
  });

  it('is sent back as tls_verify, the form left as it is', () => {
    const values = { name: 'r', tls_verify: true };
    expect(toApi(fields, values)).toEqual({ name: 'r', tls_verify: 0 });
    expect(toApi(fields, { name: 'r', tls_verify: false })).toEqual({ name: 'r', tls_verify: 1 });
    // a new one : the switch never touched, the certificate checked
    expect(toApi(fields, { name: 'r' })).toEqual({ name: 'r', tls_verify: 1 });
    expect(values.tls_verify).toBe(true);
  });

  it('is turned by the record page and by the dialog', () => {
    expect(read('src/components/AppAdminSingle.vue')).toMatch(/toApi\(fields\.value, item\.value\)/);
    expect(read('src/components/AppAdminMulti.vue')).toMatch(/toApi\(fields\.value, item\.value\)/);
  });
});

// ------------------------------------------------------------------
// its page
// ------------------------------------------------------------------
describe('a registry page', () => {
  it('has Test connection, Delete and Save ; a managed one Test connection only', () => {
    forgetMenus();
    expect(recordButtons('registries', 9)).toHaveLength(3);
    rememberRows('registry', [{ id: 1, managed: 1 }]);
    expect(recordButtons('registries', 1)).toHaveLength(1);
  });

  it('has the Details, Credentials and Used by tabs, its actions Test connection and Delete', () => {
    const page = read('src/pages/admin/registry.vue');
    expect(page).toMatch(/actions: list\.actions\.filter\(\(a\) => a\.name !== 'edit'\)/);
    expect(page).toMatch(/\/api\/v2\/registry\/\$\{encodeURIComponent\(registryId\.value\)\}\/check/);
    expect(page).toMatch(/<AppLinkedTable\s+v-if="active \|\| searching"/);
    expect(registries.actions.map((a) => a.name)).toEqual(['edit', 'test', 'delete']);
  });

  it('lists the runtime environments naming it, each opening the Designer', () => {
    const rows = registryImageRows({
      name: 'ghcr',
      used_by: [
        { name: 'rte-vmware', repository: 'rte', file: 'rte-vmware/rte.yaml' },
        { name: 'rte-netapp', repository: 'rte', file: 'rte-netapp/rte.yaml' },
      ],
    });
    expect(rows.map((r) => [r.name, r.repository, r.file])).toEqual([
      ['rte-vmware', 'rte', 'rte-vmware/rte.yaml'],
      ['rte-netapp', 'rte', 'rte-netapp/rte.yaml'],
    ]);
    expect(rows[0].to).toBe('/designer/rteimages');
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    expect(registryImageRows(null)).toEqual([]);
    expect(registryImageRows({ name: 'x' })).toEqual([]);
  });

  it("is listed on its credential's Used by tab", () => {
    const page = read('src/pages/admin/credential.vue');
    expect(page).toMatch(/axios\.get\('\/api\/v2\/registry\/', auth\)/);
    expect(page).toMatch(/kind: 'registry', to: `\/settings\/registries\/\$\{r\.id\}`/);
  });
});

// ------------------------------------------------------------------
// the Designer's Registry picker
// ------------------------------------------------------------------
describe("the Designer's Registry picker", () => {
  const rte = read('src/components/AppRteImages.vue');

  it('lists the registries of Connections > Registries, none without access', () => {
    expect(rte).toMatch(/axios\.get\('\/api\/v2\/registry'\)\.catch\(/);
    expect(rte).not.toMatch(/credential_type === 'registry'/);
  });

  it('names the registry by its name, and opens the registries dialog to add one', () => {
    expect(rte).toMatch(/registry_name: image\.registry\?\.name \|\| ''/);
    expect(rte).toMatch(/image\.registry\.name = d\.registry_name/);
    expect(rte.match(/section="registries"/g)).toHaveLength(2);
    const button = read('src/components/AppNewCredentialButton.vue');
    expect(button).toMatch(/getSettings\(t\)\[props\.section\]/);
  });
});

// ------------------------------------------------------------------
// the texts
// ------------------------------------------------------------------
describe('the Registries texts', () => {
  it('are in every language', async () => {
    for (const code of ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl']) {
      const { default: messages } = await import(`../src/locales/${code}.js`);
      expect(messages.sidebar.registries, code).toBeTruthy();
      expect(messages.settings.linked.registry, code).toBeTruthy();
      expect(messages.settings.repositories.usageHints.registries, code).toBeTruthy();
      for (const key of [
        'label',
        'description',
        'nameHelp',
        'url',
        'urlHelp',
        'skipTls',
        'skipTlsHelp',
        'credential',
        'credentialHelp',
        'runtimeEnvironment',
        'file',
        'noUse',
      ]) {
        expect(messages.settings.registries[key], `${code} ${key}`).toBeTruthy();
      }
      for (const action of ['registry_create', 'registry_update', 'registry_delete', 'registry_check_create']) {
        expect(messages.audit.actionLabels[action], `${code} ${action}`).toBeTruthy();
      }
    }
  });
});
