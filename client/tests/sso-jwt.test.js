// #1619 : an SSO provider of type JWT Authentication - the API accepts the bearer tokens of its
// issuer and audience. Its wizard and its page ask its tokens' issuer URL, audience, username
// claim and groups claim on the Credentials tab, instead of a credential ; it has no login page to
// skip, and several may be enabled.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import getSettings, { SSO_TYPES, JWT_FIELDS, JWT_REQUIRED } from '@/config/settings';
import en from '@/locales/en';

const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];
const sso = getSettings((key) => key).oauth2_providers;
const page = readFileSync(path.resolve(__dirname, '../src/pages/admin/sso-provider.vue'), 'utf8');

describe('the JWT Authentication type', () => {
  it('is the third type the wizard offers, with its label and hint', () => {
    expect(SSO_TYPES).toEqual(['azuread', 'oidc', 'jwt']);
    const type = sso.fields.find((f) => f.key === 'provider');
    expect(type.options.map((o) => o.value)).toContain('jwt');
    expect(type.render('jwt')).toBe('settings.oauth2.type_jwt');
    expect(en.settings.oauth2.type_jwt).toBe('JWT Authentication');
  });

  it("asks its tokens' issuer URL, audience and claims on the Credentials step, for its type only", () => {
    expect(JWT_FIELDS.map(([key]) => key)).toEqual(['issuer', 'audience', 'username_claim', 'groups_claim']);
    for (const [key] of JWT_FIELDS) {
      const field = sso.fields.find((f) => f.key === key);
      expect(field.step).toBe('credentials');
      expect(field.noInput).toBeFalsy();
      expect(field.dependency).toBe('provider');
      expect(field.dependencyValues).toEqual(['jwt']);
      // the issuer and the audience are required, the claims have a default
      expect(!!field.required).toBe(JWT_REQUIRED.includes(key));
      expect(field.label).toMatch(/^settings\.oauth2\./);
      expect(field.help).toMatch(/^settings\.oauth2\./);
    }
    expect(JWT_REQUIRED).toEqual(['issuer', 'audience']);
  });

  it('has no credential to choose : the credential field is the sign-in types only', () => {
    const credential = sso.fields.find((f) => f.key === 'credential');
    expect(credential.dependencyValues).toEqual(['azuread', 'oidc']);
  });

  it('says how its groups are named in a role, on the Groups step', () => {
    const groups = sso.steps.find((s) => s.key === 'groups');
    expect(groups.notes({ provider: 'jwt' }).filter(Boolean)).toEqual([{ text: 'admin.oauth2.jwtGroupsRoleMapping' }]);
    expect(groups.notes({ provider: 'oidc' }).filter(Boolean)).toEqual([]);
  });
});

describe("a JWT Authentication provider's page", () => {
  it('draws and saves its fields instead of the credential', () => {
    expect(page).toContain("const isJwt = computed(() => provider.value?.provider === 'jwt')");
    // its fields edited and saved with Save
    expect(page).toMatch(/isJwt\.value \? JWT_FIELDS\.map\(\(\[key\]\) => key\) : \['credential'\]/);
    expect(page).toContain('v-for="[key, label, help, icon, placeholder] in JWT_FIELDS"');
    // the issuer and the audience asked before saving
    expect(page).toContain("toast.warning(t('settings.oauth2.jwtRequired'))");
    // no Add credential, no credentials read
    expect(page).toContain('v-if="tabShown(\'credentials\') && !isJwt"');
    expect(page).toContain('if (!isJwt.value) loadCredentials()');
  });

  it('has Enabled only : no login page to skip', () => {
    expect(page).toContain("isJwt.value ? ['enable'] : ['enable', 'auto_login']");
    expect(page).toContain("help: t('settings.oauth2.activeHelpJwt')");
  });
});

describe('its texts', () => {
  const KEYS = [
    'type_jwt',
    'typeHint_jwt',
    'issuerUrl',
    'issuerUrlHelp',
    'audience',
    'audienceHelp',
    'usernameClaim',
    'usernameClaimHelp',
    'groupsClaim',
    'groupsClaimHelp',
    'activeHelpJwt',
    'jwtRequired',
  ];

  it('are in all 11 languages, each on one line', async () => {
    for (const lang of LANGS) {
      const messages = (await import(`../src/locales/${lang}.js`)).default;
      for (const key of KEYS) {
        const text = messages.settings.oauth2[key];
        expect(typeof text, `${lang} ${key}`).toBe('string');
        expect(text.length, `${lang} ${key}`).toBeLessThanOrEqual(90);
      }
      expect(typeof messages.admin.oauth2.jwtGroupsRoleMapping, lang).toBe('string');
    }
  });
});
