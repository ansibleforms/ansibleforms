// The left menus across a reload (lib/menuMemory.js) : a copy of what each draws kept in the tab's
// sessionStorage for its user, read back at once after a reload, read again in the background
// (lib/menuPreload.js, lib/jobsMenuCounts.js), and forgotten at logout.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { nextTick } from 'vue';

let user = 'alice';
vi.mock('@/lib/TokenStorage', () => ({
  default: { getPayload: () => (user ? { user: { username: user } } : {}), getAuthentication: () => ({}) },
}));
const lists = [];
vi.mock('@/lib/Form', () => ({
  default: {
    list: async () => {
      lists.push(1);
      return { categories: [{ name: 'Linux' }], forms: [{ name: 'New', categories: ['Linux'] }] };
    },
  },
}));
const gets = [];
vi.mock('axios', () => ({
  default: {
    get: async (url) => {
      gets.push(url);
      return { data: { records: [{ status: 'failed' }], count: 2 } };
    },
  },
}));
vi.mock('@/lib/routePermission', () => ({ mayOpen: () => true }));

// a fresh module per test : a reload of the app
const load = async () => {
  vi.resetModules();
  return import('../src/lib/menuMemory.js');
};
const config = {
  categories: [{ name: 'Linux', icon: 'linux' }],
  forms: [{ name: 'Add user', categories: ['Linux'], description: 'long', fields: [{ name: 'x' }] }],
};

beforeEach(() => {
  sessionStorage.clear();
  lists.length = 0;
  gets.length = 0;
  user = 'alice';
});

describe('the forms menu across a reload', () => {
  it('keeps only what the menu draws', async () => {
    const { packForms } = await load();
    expect(packForms(config)).toEqual({
      categories: [{ name: 'Linux', icon: 'linux' }],
      forms: [{ name: 'Add user', categories: ['Linux'] }],
    });
    expect(packForms(null)).toBeNull();
  });

  it('draws at once after a reload, from the copy of the same user', async () => {
    let memory = await load();
    memory.remembered('forms', null).value = config;
    await nextTick();
    memory = await load();
    expect(memory.remembered('forms', null).value.forms).toEqual([{ name: 'Add user', categories: ['Linux'] }]);
    expect(memory.fromReload('forms')).toBe(true);
  });

  it('never shows another user the copy', async () => {
    const memory = await load();
    memory.remembered('forms', null).value = config;
    await nextTick();
    user = 'bob';
    expect((await load()).remembered('forms', null).value).toBeNull();
  });

  it('reads the list again after a reload, and keeps the fresh one', async () => {
    let memory = await load();
    memory.remembered('forms', null).value = config;
    await nextTick();
    memory = await load();
    const { preloadMenus } = await import('../src/lib/menuPreload.js');
    await preloadMenus({ profile: { options: {} } });
    expect(lists).toHaveLength(1);
    await nextTick();
    expect(memory.fromReload('forms')).toBe(false);
    expect(memory.remembered('forms', null).value.forms[0].name).toBe('New');
    expect(JSON.parse(sessionStorage.getItem('af_menu_forms')).value.forms[0].name).toBe('New');
  });

  it('is forgotten at logout', async () => {
    const memory = await load();
    memory.remembered('forms', null).value = config;
    await nextTick();
    memory.forgetMenus();
    expect(sessionStorage.getItem('af_menu_forms')).toBeNull();
    expect((await load()).remembered('forms', null).value).toBeNull();
  });
});

describe('every left menu has its copy', () => {
  it('names the menus that come from the server', async () => {
    const { MENUS } = await load();
    expect(Object.keys(MENUS).sort()).toEqual([
      'designerCounts',
      'forms',
      'healthChecks',
      'jobs',
      'jobsFuture',
      'pageShapes',
      'pageSizes',
      'recordFacts',
    ]);
  });

  it("keeps only what chooses a record's buttons, never a row", async () => {
    const { rememberRows, recordButtons } = await import('@/lib/recordButtons');
    rememberRows('credential', [{ id: 1, name: 'db', password: 'x', credential_type: 'database' }]);
    const kept = JSON.stringify(sessionStorage);
    expect(kept).not.toContain('password');
    expect(recordButtons('credentials', 1)).toEqual(['testConnection', 'delete', 'save']);
    expect(recordButtons('credentials', 2)).toEqual(['delete', 'save']);
  });

  it('keeps of the jobs only the top jobs statuses', async () => {
    const { packJobs } = await load();
    const jobs = [
      { id: 1, status: 'success', extravars: 'x' },
      { id: 2, status: 'failed', parent_id: 1 },
    ];
    expect(packJobs(jobs)).toEqual([{ status: 'success' }]);
    expect(packJobs(null)).toBeNull();
  });

  it('keeps counts only once every one is known', async () => {
    const { packCounts } = await load();
    expect(packCounts({ schedules: 1, stored: undefined })).toBeNull();
    expect(packCounts({ schedules: 1, stored: null, system: 0 })).toEqual({ schedules: 1, stored: null, system: 0 });
  });

  it('draws the jobs counts at once after a reload, then reads them again', async () => {
    let memory = await load();
    memory.remembered('jobs', null).value = [{ status: 'success' }];
    memory.remembered('jobsFuture', {}).value = { schedules: 4, stored: 1, system: 3 };
    await nextTick();
    memory = await load();
    expect(memory.remembered('jobs', null).value).toEqual([{ status: 'success' }]);
    expect(memory.remembered('jobsFuture', {}).value).toEqual({ schedules: 4, stored: 1, system: 3 });
    const { preloadJobsMenu } = await import('../src/lib/jobsMenuCounts.js');
    await preloadJobsMenu({ showJobs: true });
    expect(gets).toContain('/api/v2/job');
    expect(gets).toContain('/api/v2/schedule/');
    expect(memory.remembered('jobs', null).value).toEqual([{ status: 'failed' }]);
    expect(memory.remembered('jobsFuture', {}).value.schedules).toBe(2);
  });

  it('draws the designer counts at once after a reload', async () => {
    let memory = await load();
    memory.remembered('designerCounts', null).value = { Forms: 12, Playbooks: 3 };
    await nextTick();
    memory = await load();
    expect(memory.remembered('designerCounts', null).value).toEqual({ Forms: 12, Playbooks: 3 });
  });

  it('shows the counts shown last until the designer lists answer, then the fresh ones', async () => {
    const memory = await load();
    memory.remembered('designerCounts', null).value = { Forms: 12, Playbooks: 3 };
    const { ref } = await import('vue');
    const { useSectionCounts } = await import('../src/composables/useSectionCounts.js');
    const counts = useSectionCounts({ loaded: ref(false), forms: ref({}), categories: ref([]), constants: ref({}) });
    expect(counts.ready.value).toBe(true);
    expect(counts.countOf('Forms')).toBe(12);
    await counts.refresh();
    await nextTick();
    expect(counts.countOf('Playbooks')).toBe(0);
    expect(memory.remembered('designerCounts', null).value.Playbooks).toBe(0);
  });
});

describe('the copy is kept whoever asked for the menu first', () => {
  it('still keeps each new value once the page part that first asked for it is gone', async () => {
    const memory = await load();
    const { effectScope } = await import('vue');
    // a page part (the start-up screen) asks first, then goes
    const part = effectScope();
    const counts = part.run(() => memory.remembered('designerCounts', null));
    part.stop();
    counts.value = { Forms: 54, Playbooks: 19 };
    await nextTick();
    expect(JSON.parse(sessionStorage.getItem('af_menu_designerCounts')).value).toEqual({ Forms: 54, Playbooks: 19 });
  });
});
