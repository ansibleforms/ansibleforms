// The folder a repository reads as its root (#1634, its `path`) : checked as it is typed with the
// server's rule (lib/repositoryFolder.js), on the repository's page (its Details, after Branch) and
// in the dialog that makes one (its first step, after Uri), with its help under it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  normalizeRepositoryFolder,
  isValidRepositoryFolder,
  repositoryFolderError,
} from '../src/lib/repositoryFolder.js';
import en from '../src/locales/en.js';

const page = readFileSync(resolve(__dirname, '../src/pages/admin/repository.vue'), 'utf8');
const settings = readFileSync(resolve(__dirname, '../src/config/settings.js'), 'utf8');
const LOCALES = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];
// a translation function that gives the key back : what the field says is its key
const t = (key) => key;

describe('a repository folder, as typed', () => {
  it('is sent trimmed, without a trailing slash ; empty for the whole repository', () => {
    expect(normalizeRepositoryFolder(' prod/ ')).toBe('prod');
    expect(normalizeRepositoryFolder('envs/prod//')).toBe('envs/prod');
    expect(normalizeRepositoryFolder(null)).toBe('');
    expect(normalizeRepositoryFolder(undefined)).toBe('');
  });

  it('a folder of the repository is accepted, an empty one too', () => {
    for (const ok of ['', 'prod', 'envs/prod', 'envs/prod/', ' dev ', 'dev_1.a-b']) {
      expect(isValidRepositoryFolder(ok), ok).toBe(true);
      expect(repositoryFolderError(t, ok)).toBe('');
    }
  });

  it('no folder inside the repository is refused, saying how one is written', () => {
    for (const bad of ['/prod', '../x', 'a/../b', 'a//b', '.git', 'a/.hidden', 'a b', 'a..b', 'x'.repeat(251)]) {
      expect(isValidRepositoryFolder(bad), bad).toBe(false);
      expect(repositoryFolderError(t, bad)).toBe('settings.repositories.folderInvalid');
    }
  });
});

describe("the field, on the repository's page and in its dialog", () => {
  it('its page : after Branch, its help under it, checked as typed, saved normalised', () => {
    expect(page).toMatch(/'branch',\s*\/\/[^\n]*\n\s*'path',/);
    expect(page).toContain('v-model="edit.path"');
    expect(page).toContain(':help="t(\'settings.repositories.helpFolder\')"');
    expect(page).toContain(':label="t(\'settings.repositories.folder\')"');
    expect(page).toContain(':errors="folderError ? [folderError] : []"');
    expect(page).toContain('data.path = normalizeRepositoryFolder(data.path);');
    // after Branch in its Details
    expect(page.indexOf('v-model="edit.path"')).toBeGreaterThan(page.indexOf('v-model="edit.branch"'));
  });

  it('its dialog : a field with its icon, its help and the same check', () => {
    expect(settings).toMatch(
      /key: 'path',\s*icon: 'folder',\s*label: t\('settings\.repositories\.folder'\),[\s\S]{0,200}validator: \(value\) => repositoryFolderError\(t, value\),/,
    );
  });

  it('its texts in every language, the help and the refusal sentences', async () => {
    for (const code of LOCALES) {
      const { default: messages } = await import(`../src/locales/${code}.js`);
      const r = messages.settings.repositories;
      expect(r.folder, code).toBeTruthy();
      expect(r.folder, code).not.toMatch(/[.。]$/);
      for (const key of ['helpFolder', 'folderInvalid']) {
        expect(r[key], `${code} ${key}`).toMatch(/[.。]$/);
        // one rendered line under its field
        expect(r[key].length, `${code} ${key}`).toBeLessThanOrEqual(90);
      }
    }
    expect(en.settings.repositories.helpFolder).toContain('folder down');
  });
});
