// Connections > Tracing : the collectors' fields, the credential type that carries their token, and
// the read only one of the environment.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import getSettings, { CREDENTIAL_TYPES } from '@/config/settings';
import { recordButtons, rememberRows } from '@/lib/recordButtons';

const t = (key) => key;
const read = (file) => readFileSync(file, 'utf8');

describe('a trace collector', () => {
  const fields = getSettings(t).tracing.fields;

  it('names a credential of type tracing, and has no header of its own', () => {
    const credential = fields.find((f) => f.key === 'credential');
    expect(credential.createDefaults).toEqual({ credential_type: 'tracing' });
    expect(credential.choicesWhen({ name: 'a', credential_type: 'tracing' })).toBe(true);
    expect(credential.choicesWhen({ name: 'a', credential_type: 'api' })).toBe(false);
    expect(fields.some((f) => f.key === 'token_header')).toBe(false);
  });

  it("is listed on its credential's Used by tab", () => {
    const page = read('src/pages/admin/credential.vue');
    expect(page).toMatch(/axios\.get\('\/api\/v2\/tracecollector\/', auth\)/);
    expect(page).toMatch(/kind: 'traceCollector'/);
  });
});

describe('a tracing credential', () => {
  it('has the header its token is sent in, the other types none', () => {
    expect(CREDENTIAL_TYPES).toContain('tracing');
    const header = getSettings(t).credentials.fields.find((f) => f.key === 'token_header');
    expect(header.dependencyValues).toEqual(['tracing']);
    expect(read('src/pages/admin/credential.vue')).toMatch(
      /data\.token_header = e\.credential_type === 'tracing' \? e\.token_header\.trim\(\) : '';/,
    );
  });
});

describe("a tracing credential's user", () => {
  it('stays on the credential when its token is in a secret store', () => {
    const { beforeSave, fields } = getSettings(t).credentials;
    const store = { secret_source: 'store', secret_action: 'point', secret_store: 'vault', secret_ref: 'kv/x' };
    const item = { name: 'a', credential_type: 'tracing', user: 'tenant', password: '', ...store };
    expect(beforeSave({ ...item })).toMatchObject({ user: 'tenant', secret_ref: 'kv/x' });
    expect(beforeSave({ ...item, credential_type: 'userpass' })).not.toHaveProperty('user');
    const user = fields.find((f) => f.key === 'user');
    expect(user.showWhen(item)).toBe(true);
    expect(user.showWhen({ ...item, credential_type: 'userpass' })).toBe(false);
  });
});

describe("the environment's collector", () => {
  it('can be tested, not saved nor deleted', () => {
    rememberRows('tracecollector', [
      { id: 'environment', name: 'environment', managed: 1 },
      { id: 1, name: 'a' },
    ]);
    expect(recordButtons('tracing', 'environment')).toHaveLength(1);
    expect(recordButtons('tracing', 1)).toHaveLength(3);
    const page = read('src/components/AppAdminSingle.vue');
    expect(page).toMatch(/!\(isReadOnlyRecord && action\.name === 'delete'\)/);
    expect(page).toMatch(/v-if="!isReadOnlyRecord"\s*icon="save"/);
  });
});

describe("a stored credential's secret", () => {
  it('is called what its label calls it : a token, a client secret or a password', () => {
    const page = read('src/pages/admin/credential.vue');
    expect(page).toMatch(/secret \? 'secretKeep' : token \? 'tokenKeep' : 'passwordKeep'/);
  });
});

describe('a credential without a description', () => {
  it('is saved from its page : only its name is required', () => {
    expect(read('src/pages/admin/credential.vue')).toMatch(/if \(!e\.name\.trim\(\)\) \{\s*toast\.warning/);
  });
});
