// The backups page has two buttons where it had Add backup : Import backup, then Create backup.
// Create backup is the list's own Add (AppAdminMulti), its text and its dialog's title from
// settings.createLabel, its dialog medium as it only asks a description ; Import backup opens
// AppBackupImportDialog, medium too, whose Import stays off until a file is chosen.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import getSettings from '@/config/settings';
import { withoutComments } from './vueSource.js';

const read = (path) => readFileSync(resolve(__dirname, '..', path), 'utf8');
const all = getSettings((key) => key);
const LOCALES = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];
const page = withoutComments(read('src/pages/admin/backups.vue'));
const dialog = withoutComments(read('src/components/AppBackupImportDialog.vue'));
const multi = withoutComments(read('src/components/AppAdminMulti.vue'));

/**
 * A message of a locale, by its dotted key.
 *
 * Args:
 *   messages (object): the locale's messages.
 *   key (string): the key (settings.backups.create).
 *
 * Returns:
 *   any: the message, undefined when missing.
 */
const message = (messages, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), messages);

describe('Create backup', () => {
  it("is the list's Add, saying Create backup, its dialog medium", () => {
    expect(all.backups.createLabel).toBe('settings.backups.create');
    expect(all.backups.dialogSize).toBe('md');
  });

  it('says its own text on the Add button and the dialog title ; other lists keep Add <item>', () => {
    expect(multi).toMatch(
      /settings\.createLabel \|\| t\('settings\.common\.addItem', \{ item: objectLabelInSentence \}\)/,
    );
    expect(multi).toMatch(/props\.settings\.createLabel \|\| t\('settings\.common\.newItem'/);
    // no other list gives one
    const others = Object.entries(all).filter(([k, s]) => k !== 'backups' && s && s.createLabel);
    expect(others.map(([k]) => k)).toEqual([]);
  });
});

describe('Import backup', () => {
  it('is a button of its own, before Create backup, opening its dialog', () => {
    const before = page.slice(page.indexOf('<template #actionsBefore>'), page.indexOf('</AppAdminMulti>'));
    expect(before).toMatch(
      /<BsButton icon="file-import" @click="importing = true">\{\{ t\('settings\.backups\.import'\) \}\}/,
    );
    expect(page).toMatch(
      /<AppBackupImportDialog v-if="importing" @close="importing = false" @imported="adminMulti\?\.loadItems\(\)" \/>/,
    );
  });

  it('opens a medium dialog with a bold file field and an optional description', () => {
    expect(dialog).toMatch(/<BsModal size="md"/);
    expect(dialog).toMatch(/<label class="form-label fw-bold" for="af-backup-import-file">/);
    expect(dialog).toMatch(/<BsInputFileRaw[\s\S]*?accept="\.tar\.gz,\.tgz,application\/gzip"/);
    expect(dialog).toMatch(/<label class="form-label fw-bold mt-3" for="af-backup-import-description">/);
  });

  it('keeps Import off until a file is chosen, and while it uploads', () => {
    expect(dialog).toMatch(/const canImport = computed\(\(\) => !!file\.value && !busy\.value\);/);
    expect(dialog).toMatch(/:disabled="!canImport"[^>]*@click="importBackup\(\)"/);
    expect(dialog).toMatch(/if \(!canImport\.value\) return;/);
  });

  it('posts the file to the import route, then reports and reloads the list', () => {
    expect(dialog).toMatch(/axios\.post\('\/api\/v2\/backup\/import', form/);
    expect(dialog).toMatch(/form\.append\('file', file\.value\)/);
    expect(dialog).toMatch(/toast\.success\(/);
    expect(dialog).toMatch(/emit\('imported', result\.data\)/);
    expect(dialog).toMatch(
      /toast\.error\(Helpers\.parseAxiosResponseError\(err, t\('admin\.backups\.importFailed'\)\)\)/,
    );
  });
});

describe('the texts', () => {
  const keys = [
    'settings.backups.create',
    'settings.backups.import',
    'admin.backups.importFile',
    'admin.backups.importFileHelp',
    'admin.backups.importDescriptionHelp',
    'admin.backups.imported',
    'admin.backups.importFailed',
    'audit.actionLabels.backup_import',
    'audit.actionLabels.backup_import_create',
  ];

  it('are in English as decided', async () => {
    const en = (await import('@/locales/en.js')).default;
    expect(message(en, 'settings.backups.create')).toBe('Create backup');
    expect(message(en, 'settings.backups.import')).toBe('Import backup');
    // the dialog's button says what the page's says, as Create backup's
    expect(dialog).toMatch(/t\('settings\.backups\.import'\)/);
    expect(dialog).not.toMatch(/importAction/);
  });

  it('are in every language, each on one line', async () => {
    for (const lang of LOCALES) {
      const messages = (await import(`@/locales/${lang}.js`)).default;
      for (const key of keys) {
        const text = message(messages, key);
        expect(typeof text, `${lang} ${key}`).toBe('string');
        // a field help under its input : about 80 to 90 characters at most
        expect(text.length, `${lang} ${key}`).toBeLessThanOrEqual(90);
      }
    }
  });
});

describe('Create backup, in its dialog', () => {
  const multi = withoutComments(read('src/components/AppAdminMulti.vue'));

  it('is blue with the backup icon, not an orange Save, greyed out until a description is given', () => {
    expect(all.backups.createNeeds).toEqual(['description']);
    expect(multi).toMatch(
      /v-if="action == 'new' && \(!wizardActive \|\| isLastStep\) && settings\.createLabel"\s*:icon="settings\.createIcon \|\| objectIcon"\s*:disabled="!createReady"/,
    );
    expect(multi).toMatch(
      /\(props\.settings\.createNeeds \|\| \[\]\)\.every\(\(key\) => String\(item\.value\?\.\[key\] \?\? ''\)\.trim\(\) !== ''\)/,
    );
    // every other page keeps its orange Save
    expect(multi).toMatch(/<BsButton v-else-if="action == 'new' && \(!wizardActive \|\| isLastStep\)" icon="save"/);
  });

  it('on the page, has the backup icon too', () => {
    expect(multi).toMatch(/:icon="settings\.createLabel \? settings\.createIcon \|\| objectIcon : 'plus'"/);
    // the mirror of Import backup's
    expect(all.backups.createIcon).toBe('file-export');
    expect(page).toMatch(/icon="file-import"/);
  });
});
