// The placeholders drawn from a page as it was left (lib/pageShape.js, lib/pageSkeleton.js) : a
// record's title, tabs, fields and buttons ; a form's name, buttons and groups ; a job's buttons ;
// a settings page's tab counts ; the pager under a list ; a designer section's title and tabs. And
// the grey columns of a list in a narrow window (lib/listSkeleton.js fitListColumns).
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/TokenStorage', () => ({
  default: { getPayload: () => ({ user: { username: 'alice', type: 'local' } }), getAuthentication: () => ({}) },
}));
let held = false;
vi.mock('@/lib/designerHeld', () => ({ wasHeld: () => held }));

const { pageSkeleton, formButtons } = await import('@/lib/pageSkeleton');
const { remembered } = await import('@/lib/menuMemory');
const { fitListColumns, listColumns } = await import('@/lib/listSkeleton');

const t = (key) => key;
const i18n = { t, te: () => false, locale: 'en' };
const options = { showJobs: true, showSettings: true, showExtraVars: true, allowStoredJobs: false };

/**
 * Keeps a page's shape as the page would have left it.
 *
 * Args:
 *   path (string): the page's address.
 *   shape (object): its shape.
 */
function leave(path, shape) {
  const shapes = remembered('pageShapes');
  shapes.value = { ...(shapes.value || {}), [path]: shape };
}

beforeEach(() => {
  sessionStorage.clear();
  remembered('pageShapes').value = null;
  held = false;
});

describe('a record page as it was left', () => {
  const shape = {
    crumbs: ['Settings', 'Access', 'Users', 'admin', 'Details'],
    tabs: {
      items: [
        { icon: 'circle-info', label: 'Details' },
        { icon: 'users', label: 'Groups', count: '3' },
      ],
      active: 0,
    },
    buttons: ['search', { icon: 'floppy-disk', label: 'Save' }],
    fields: [{ label: 'Name', required: true, kind: 'box', span: 86 }],
  };

  it('names the record in its title and draws its tabs, fields and buttons', () => {
    leave('/settings/users/1', shape);
    const look = pageSkeleton('/settings/users/1', i18n, options);
    expect(look.crumbs.map((c) => c.title)).toContain('admin');
    expect(look.tabItems).toEqual(shape.tabs.items);
    expect(look.parts[0]).toEqual({ shape: 'form', fields: shape.fields });
    expect(look.buttons).toEqual(shape.buttons);
  });

  it('draws the usual placeholders when it was never left', () => {
    const look = pageSkeleton('/settings/users/1', i18n, options);
    expect(look.crumbs.some((c) => c && c.title == null)).toBe(true);
    expect(look.buttons[0]).toBe('search');
  });

  it('draws a table tab with the rows and heights it showed, without a header when it had none', () => {
    leave('/settings/users/1/groups', {
      ...shape,
      fields: undefined,
      table: { columns: [{ width: 40, kind: 'icon' }], rows: 3, headless: true, rowHeights: [40, 40, 41] },
    });
    const part = pageSkeleton('/settings/users/1/groups', i18n, options).parts[0];
    expect(part).toMatchObject({ shape: 'table', count: 3, headless: true, rowHeights: [40, 40, 41] });
  });
});

describe('a form as it was left', () => {
  it('has its search and the buttons the user options give before it was ever left', () => {
    const look = pageSkeleton('/form/add-user', i18n, options);
    expect(look.buttons).toEqual(formButtons(options));
    expect(formButtons(options)).toEqual(['search', 'favourite', 'history', 'showExtravars', 'reloadForm']);
    expect(formButtons({ allowStoredJobs: true })).toContain('loadFromStore');
  });

  it('draws its name, its buttons and its groups, without the card', () => {
    const form = { offset: 10, height: 400, toolbar: [104], groups: [{ top: 48, height: 130, fields: [] }] };
    leave('/form/add-user', { crumbs: ['Forms', 'Add user'], buttons: ['search', 120], form });
    const look = pageSkeleton('/form/add-user', i18n, options);
    expect(look.crumbs.at(-1).title).toBe('Add user');
    expect(look.bare).toBe(true);
    expect(look.buttons).toEqual(['search', 120]);
    expect(look.parts).toEqual([{ shape: 'formPage', form }]);
  });
});

describe('a job as it was left', () => {
  it('draws the buttons it showed', () => {
    const buttons = ['search', { icon: 'arrow-rotate-right', label: 'Relaunch job' }];
    leave('/jobs/743', { crumbs: ['Jobs', 'Job #743'], buttons });
    expect(pageSkeleton('/jobs/743', i18n, options).buttons).toEqual(buttons);
  });
});

describe('a settings page in tabs as it was left', () => {
  it('keeps the counts its tabs showed and its own buttons', () => {
    const look = pageSkeleton('/observability/status', i18n, options);
    const items = look.tabItems.map((x, i) => ({ icon: x.icon, label: x.label, ...(i === 0 ? { count: '5' } : {}) }));
    leave('/observability/status', { crumbs: ['Settings'], tabs: { items, active: 0 }, buttons: ['search', 99] });
    const left = pageSkeleton('/observability/status', i18n, options);
    expect(left.tabItems[0].count).toBe('5');
    expect(left.buttons).toEqual(look.buttons);
  });

  it('ignores the counts of tabs that are not the same any more', () => {
    leave('/observability/status', {
      crumbs: ['Settings'],
      tabs: { items: [{ label: 'Other', count: '5' }], active: 0 },
    });
    expect(pageSkeleton('/observability/status', i18n, options).tabItems.some((x) => x.count === '5')).toBe(false);
  });
});

describe('the pager under a list', () => {
  const pager = { count: '1–10 of 18', size: '100', boxes: [{ label: 'Previous', before: 'angles-left' }] };

  it('is drawn as it was left under a table', () => {
    leave('/settings/users', { crumbs: ['Settings'], pager });
    expect(pageSkeleton('/settings/users', i18n, options).pager).toEqual(pager);
  });

  it('is not drawn on a page without a table', () => {
    leave('/settings/general', { crumbs: ['Settings'], pager });
    expect(pageSkeleton('/settings/general', i18n, options).pager).toBeUndefined();
  });
});

describe('a designer section held the last time', () => {
  it('names the section, the form as it was left and the editor, its tabs with the open one', () => {
    held = true;
    leave('/designer/forms/approval-demo/visual', { crumbs: ['Designer', 'Forms', 'Approval demo', 'Visual'] });
    const look = pageSkeleton('/designer/forms/approval-demo/visual', i18n, options);
    expect(look.crumbs.map((c) => c.title)).toEqual(['nav.designer', 'nav.forms', 'Approval demo', 'designer.visual']);
    expect(look.tabItems.map((x) => x.label)).toEqual(['YAML', 'designer.visual', 'designer.preview']);
    expect(look.tabActive).toBe(1);
    expect(look.headerActions).toEqual(['search', 'lockedByMe']);
  });

  it('shows its switch off and no section when it was not held', () => {
    const look = pageSkeleton('/designer/forms', i18n, options);
    expect(look.headerActions).toEqual(['search', 'startDesigner']);
    expect(look.tabs).toBeUndefined();
  });
});

describe('a list in a narrow window', () => {
  it('keeps its columns as they are when they fit or the width is not known', () => {
    const columns = listColumns('users');
    expect(fitListColumns(columns, 0)).toBe(columns);
    expect(fitListColumns(columns, 5000)).toEqual(columns);
  });

  it('leaves out the columns its table drops and shares the room between the wide ones', () => {
    const columns = [
      { width: 44, kind: 'check' },
      { width: 400, head: 40 },
      { width: 400, head: 40, hideBelow: 900 },
      { width: 300, head: 40, keep: true },
      { width: 80, head: 20 },
      { kind: 'spacer' },
    ];
    const fitted = fitListColumns(columns, 600);
    expect(fitted).toHaveLength(5);
    // what the kept ones leave (600 - 44 - 300 = 256) : the narrow one whole, the wide one the rest
    expect(fitted.map((c) => c.width)).toEqual([44, 176, 300, 80, 0]);
    expect(fitted.at(-1).squeezed).toBe(true);
  });

  it('never makes a column narrower than its header', () => {
    const fitted = fitListColumns(
      [
        { width: 400, head: 200 },
        { width: 400, head: 10 },
      ],
      200,
    );
    expect(fitted[0].width).toBe(255);
    expect(fitted[1].width).toBe(100);
  });
});
