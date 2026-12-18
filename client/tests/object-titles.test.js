// A list's New title and Add button in every language : the shared templates ("New {item}",
// "Add {item}") cannot agree with a noun's gender or case, so a list names its own words
// (settings.titleKey) and every language whose grammar needs them gives them.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p) => readFileSync(resolve(__dirname, '../src', p), 'utf8');
const keys = [...read('config/settings.js').matchAll(/titleKey: '(\w+)'/g)].map((m) => m[1]);
// the languages whose adjective agrees with its noun ; Polish puts the Add button's noun in the accusative
const GENDERED = ['fr', 'es', 'it', 'de', 'ca', 'pt', 'nl', 'pl'];

describe("a list's New title and Add button", () => {
  it('every list with a title key has its words in every gendered language, and the Add words in Polish', async () => {
    expect(keys.length).toBeGreaterThan(15);
    for (const lang of GENDERED) {
      const common = (await import(`../src/locales/${lang}.js`)).default.settings.common;
      for (const key of keys) expect(common.newTitle?.[key], `${lang} newTitle.${key}`).toBeTruthy();
    }
    const pl = (await import('../src/locales/pl.js')).default.settings.common;
    for (const key of keys) expect(pl.addLabel?.[key], `pl addLabel.${key}`).toMatch(/^Dodaj /);
    // French and Catalan give the Add button's noun its article : Ajouter un registre, Afegeix una base de dades
    for (const [lang, add] of [
      ['fr', /^Ajouter (un|une) /],
      ['ca', /^Afegeix (un|una) /],
    ]) {
      const common = (await import(`../src/locales/${lang}.js`)).default.settings.common;
      for (const key of keys) expect(common.addLabel?.[key], `${lang} addLabel.${key}`).toMatch(add);
    }
    // and the Edit and Delete dialog titles too : Modifier le registre, Suprimeix la base de dades
    for (const [lang, edit, del] of [
      ['fr', /^Modifier (le |la |l')/, /^Supprimer (le |la |l')/],
      ['ca', /^Edita (el |la |l')/, /^Suprimeix (el |la |l')/],
      // Polish has no article but puts the noun in the accusative, as its Add button does
      ['pl', /^Edytuj /, /^Usuń /],
    ]) {
      const common = (await import(`../src/locales/${lang}.js`)).default.settings.common;
      for (const key of keys) {
        expect(common.editTitle?.[key], `${lang} editTitle.${key}`).toMatch(edit);
        expect(common.deleteTitle?.[key], `${lang} deleteTitle.${key}`).toMatch(del);
      }
    }
  });

  it('the words agree : no title the template used to get wrong', async () => {
    const fr = (await import('../src/locales/fr.js')).default.settings.common.newTitle;
    const de = (await import('../src/locales/de.js')).default.settings.common.newTitle;
    const es = (await import('../src/locales/es.js')).default.settings.common.newTitle;
    expect(fr.users).toBe('Nouvel utilisateur');
    expect(de.schedules).toBe('Neuer Zeitplan');
    expect(es.schedules).toBe('Nueva programación');
    expect((await import('../src/locales/pl.js')).default.settings.common.addLabel.groups).toBe('Dodaj grupę');
    const frAdd = (await import('../src/locales/fr.js')).default.settings.common.addLabel;
    expect([frAdd.registries, frAdd.databases]).toEqual(['Ajouter un registre', 'Ajouter une base de données']);
    const frCommon = (await import('../src/locales/fr.js')).default.settings.common;
    expect([frCommon.editTitle.registries, frCommon.deleteTitle.registries, frCommon.deleteTitle.databases]).toEqual([
      'Modifier le registre',
      'Supprimer le registre',
      'Supprimer la base de données',
    ]);
    const ca = (await import('../src/locales/ca.js')).default.settings;
    expect([ca.common.editTitle.registries, ca.common.deleteTitle.users]).toEqual([
      'Edita el registre',
      "Suprimeix l'usuari",
    ]);
    expect(ca.interface.addLink).toBe('Afegeix un enllaç');
    const pl = (await import('../src/locales/pl.js')).default.settings.common;
    expect([pl.editTitle.groups, pl.deleteTitle.groups, pl.editTitle.databases, pl.deleteTitle.registries]).toEqual([
      'Edytuj grupę',
      'Usuń grupę',
      'Edytuj bazę danych',
      'Usuń rejestr',
    ]);
    expect((await import('../src/locales/de.js')).default.settings.common.addLabel.storedJobs).toBe(
      'Gespeicherten Job hinzufügen',
    );
  });

  it('AppAdminMulti reads them from the language itself, the template otherwise', () => {
    const src = read('components/AppAdminMulti.vue');
    expect(src).toContain('te(key, locale.value)');
    expect(src).toContain("ownWords('newTitle') ||");
    expect(src).toMatch(/\{\{ (settings\.createLabel \|\| )?addLabel \}\}/);
    expect(src).toContain("ownWords('editTitle') ||");
    expect(src).toContain("ownWords('deleteTitle') ||");
    expect(src).toContain('{{ deleteTitle }}');
    // a button starts with a capital, also where the noun comes first : Registry toevoegen
    expect(src).toContain('addButtonLabel(');
    expect(read('lib/addLabel.js')).toContain('words.charAt(0).toLocaleUpperCase(locale)');
  });

  it("a wizard's buttons are a step's, the pager keeps a page's words", async () => {
    for (const p of [
      'components/AppAdminMulti.vue',
      'components/AppWorkflowEditor.vue',
      'pages/profile.vue',
      'pages/admin/roles.vue',
    ]) {
      expect(read(p), p).not.toMatch(/t\('common\.(next|previous)'\)/);
    }
    expect(read('components/BsPagination.vue')).toContain("t('common.next')");
    const zh = (await import('../src/locales/zh.js')).default.common;
    expect([zh.previousStep, zh.nextStep, zh.next]).toEqual(['上一步', '下一步', '下一页']);
    expect((await import('../src/locales/pl.js')).default.common.nextStep).toBe('Dalej');
  });

  it("a schedule's Timing is not the word of its Schedule tab, Polish's Last launch is not its Last run", async () => {
    for (const lang of ['es', 'fr', 'it', 'ca', 'pt', 'pl']) {
      const s = (await import(`../src/locales/${lang}.js`)).default.settings;
      expect(s.schedules.timing, lang).not.toBe(s.schedules.stepSchedule);
    }
    const pl = (await import('../src/locales/pl.js')).default.settings;
    expect(pl.schedules.lastLaunch).not.toBe(pl.fields.lastRun);
    expect((await import('../src/locales/nl.js')).default.sidebar.categories).toBe('Categorieën');
  });

  it('a registry, a container and Enabled are each one word in a language', async () => {
    // every text of a language, without its keys
    const texts = async (lang) => {
      const all = [];
      const walk = (o) => Object.values(o).forEach((v) => (typeof v === 'string' ? all.push(v) : walk(v)));
      walk((await import(`../src/locales/${lang}.js`)).default);
      return all.join('\n');
    };
    expect(await texts('it')).not.toMatch(/registry/i);
    expect(await texts('ja')).not.toMatch(/コンテナ(?!ー)/);
    expect(await texts('ca')).not.toContain('Habilitat');
  });
});
