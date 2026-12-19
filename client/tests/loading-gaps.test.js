// Pages keep their title line's buttons, their tabs and their pager while they load : what the
// start-up screen draws from the address (lib/pageSkeleton.js) stays until the page has its own,
// nothing leaves and comes back.
//
//  - a record's page draws the start-up screen's look (AppPageSkeleton) until its record is read,
//    its search and buttons, tabs, table or fields and pager as it was left ; its own tabs when
//    none were kept (withOwnTabs) ;
//  - the lists that read their rows themselves (Settings > Roles, the API tokens, the jobs) keep
//    their pager grey as it was left, as AppAdminMulti does.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('@/lib/TokenStorage', () => ({
  default: { getPayload: () => ({ user: { username: 'alice', type: 'local' } }), getAuthentication: () => ({}) },
}));
const { withOwnTabs } = await import('@/lib/pageSkeleton');

const src = (p) => readFileSync(resolve(__dirname, '../src', p), 'utf8');

// every record page, by its record's name in the page
const RECORDS = {
  'pages/admin/group.vue': 'group',
  'pages/admin/role.vue': 'role',
  'pages/admin/user.vue': 'user',
  'pages/admin/directory-user.vue': 'user',
  'pages/admin/directory-group.vue': 'group',
  'pages/admin/announcement.vue': 'record',
  'pages/admin/backup.vue': 'record',
  'pages/admin/builder.vue': 'builder',
  'pages/admin/credential.vue': 'credential',
  'pages/admin/disclaimer-version.vue': 'record',
  'pages/admin/label.vue': 'record',
  'pages/admin/notification-channel.vue': 'channel',
  'pages/admin/repository.vue': 'repo',
  'pages/admin/runner.vue': 'runner',
  'pages/admin/secret-store.vue': 'store',
  'pages/admin/sso-provider.vue': 'provider',
  'pages/admin/syslog-server.vue': 'server',
  'pages/schedule.vue': 'schedule',
  'pages/stored-job.vue': 'stored',
  'pages/system-task.vue': 'task',
};

describe('a record page while it reads its record', () => {
  for (const [file, rec] of Object.entries(RECORDS)) {
    it(`${file} draws the start-up screen's look, not placeholders of its own`, () => {
      const s = src(file);
      expect(s).toContain(`v-if="authenticated && (loaded || ${rec})"`);
      expect(s).toContain('<AppPageSkeleton v-else :tabs="tabs" :activeTab="activeTab" />');
      // no title line, tabs or fields of its own while loading : they would differ from the look's
      expect(s).not.toMatch(/v-else-if="!loaded[^"]*" #(actions|tabs)/);
      expect(s).not.toMatch(/v-else-if="!loaded[^"]*" shape="form"/);
    });
  }
});

describe('withOwnTabs', () => {
  const tabs = [
    { key: 'details', icon: 'sliders', label: 'Details' },
    { key: 'users', icon: 'users', label: 'Users' },
  ];
  it('gives a look without kept tabs the page’s own, the open one too', () => {
    const look = withOwnTabs({ tabs: 4, parts: [] }, tabs, 'users');
    expect(look.tabs).toBe(2);
    expect(look.tabItems).toBe(tabs);
    expect(look.tabActive).toBe(1);
  });
  it('opens the first when the key is unknown', () => {
    expect(withOwnTabs({ tabs: 4 }, tabs, 'nope').tabActive).toBe(0);
  });
  it('keeps the tabs kept as the page was left, and a look without tabs given', () => {
    const kept = { tabs: 2, tabItems: [{ label: 'Details' }, { label: 'Groups', count: '3' }], tabActive: 1 };
    expect(withOwnTabs(kept, tabs, 'details')).toBe(kept);
    const look = { tabs: 4 };
    expect(withOwnTabs(look, null, null)).toBe(look);
    expect(withOwnTabs(null, tabs, 'users')).toBe(null);
  });
});

describe('the lists that read their rows themselves keep their pager', () => {
  it('Settings > Roles draws its pager as it was left while it loads', () => {
    expect(src('pages/admin/roles.vue')).toMatch(/<AppSkeleton v-if="!loaded && keptPager" shape="pager"/);
  });
  it('the API tokens move a grey pager under the card while they are read', () => {
    const s = src('components/AppApiTokens.vue');
    expect(s).toMatch(
      /<template v-if="!loaded">[\s\S]*<Teleport v-if="pagerTo && keptPager"[\s\S]*<\/template>\s*<BsDataTable\s+v-else/,
    );
  });
  it('the jobs list draws its pager as it was left until the jobs are read', () => {
    expect(src('pages/jobs.vue')).toMatch(/<AppSkeleton v-if="!isJobPage && !jobsLoaded && keptPager" shape="pager"/);
  });
});

describe('a list address with a word after it', () => {
  it('names a record only by its records’ words', async () => {
    const { isRecordWord } = await import('@/lib/pageSkeleton');
    expect(isRecordWord('disclaimer', 'versions')).toBe(false);
    expect(isRecordWord('disclaimer', '3')).toBe(true);
    expect(isRecordWord('sso', 'providers')).toBe(false);
    expect(isRecordWord('sso', '2')).toBe(true);
    expect(isRecordWord('backups', '20261219093000')).toBe(true);
    expect(isRecordWord('backups', 'latest')).toBe(false);
    expect(isRecordWord('audit-log', '5')).toBe(false);
    // the other lists : any word, a role's name too
    expect(isRecordWord('roles', 'admin')).toBe(true);
  });

  it('draws /settings/disclaimer/versions as the disclaimers list, not a record', async () => {
    const { pageSkeleton } = await import('@/lib/pageSkeleton');
    const i18n = { t: (k) => k, te: () => false, locale: 'en' };
    const look = pageSkeleton('/settings/disclaimer/versions', i18n, { showSettings: true });
    expect(look.record).toBeFalsy();
    expect(look.parts[0].shape).toBe('table');
    expect(pageSkeleton('/settings/disclaimer/versions', i18n, { showSettings: true }).buttons).toEqual(
      pageSkeleton('/settings/disclaimer', i18n, { showSettings: true }).buttons,
    );
    expect(pageSkeleton('/settings/disclaimer/4', i18n, { showSettings: true }).record).toBe(true);
  });
});
