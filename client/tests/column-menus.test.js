// The menu of a table's column : what it filters by, the rows it keeps and the order it gives.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import { VueDatePicker } from '@vuepic/vue-datepicker';

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (k) => k }) }));

import Time from '@/lib/Time';
import { PILL, pill } from '@/lib/tableCells';
import { dayCalendar, filterKind, isFiltered, noFilter, passes, statusPillFilter, UNITS } from '@/lib/columnFilter';
import { useColumnMenus } from '@/composables/useColumnMenus';

const yesNo = { yes: 'Yes', no: 'No' };
const textOf = (row, col) => String((col.value ? col.value(row) : row[col.key]) ?? '');
const keeps = (col, filter, row) => passes(row, col, { ...noFilter(filter.kind), ...filter }, textOf, yesNo);

describe('what a column filters by', () => {
  it('its values, a number or a date, by what it shows', () => {
    const kind = (col, ...rows) => filterKind(col, rows, textOf);
    expect(kind({ key: 'a' }, { a: 'web1' }, { a: 'web2' })).toBe('values');
    expect(kind({ key: 'a' }, { a: 3 }, { a: null }, { a: 12 })).toBe('number');
    expect(kind({ key: 'a', value: (r) => r.a.toLocaleString('en') }, { a: 1234 })).toBe('number');
    // a name that is a number now and then, and a code the column only sorts by
    expect(kind({ key: 'a' }, { a: 3 }, { a: 'three' })).toBe('values');
    expect(kind({ key: 'a', sortValue: () => 2, value: () => 'failed' }, { a: 1 })).toBe('values');
    const at = '2026-12-28T10:00:00.000Z';
    const date = { key: 'at', value: (r) => r.at && Time.format(r.at) };
    expect(kind(date, { at: null }, { at })).toBe('date');
    expect(kind({ ...date, sortValue: (r) => Date.parse(r.at) || 0 }, { at })).toBe('date');
    // words around the number : the column says its unit
    expect(kind({ key: 'a', unit: UNITS.minutes, value: () => '5m 0s' }, { a: 300 })).toBe('number');
  });

  it('a unit : typed as shown, compared as held', () => {
    const col = {
      key: 's',
      unit: UNITS.minutes,
      value: (r) => (r.s === null ? '' : `${r.s}s`),
      sortValue: (r) => r.s ?? -1,
    };
    expect(keeps(col, { kind: 'number', from: '5' }, { s: 300 })).toBe(true);
    expect(keeps(col, { kind: 'number', from: '5' }, { s: 299 })).toBe(false);
    expect(keeps(col, { kind: 'number', to: '5' }, { s: 60 })).toBe(true);
    // unknown : in no range
    expect(keeps(col, { kind: 'number', to: '5' }, { s: null })).toBe(false);
  });

  it('days, both included, on the clock of the time zone shown', () => {
    vi.spyOn(Time, 'zone').mockReturnValue('Asia/Tokyo');
    const col = { key: 'at', value: (r) => r.at && Time.format(r.at) };
    // the 28th in UTC, the 29th in Tokyo
    const row = { at: '2026-12-28T20:00:00.000Z' };
    expect(keeps(col, { kind: 'date', from: '2026-12-29', to: '2026-12-29' }, row)).toBe(true);
    expect(keeps(col, { kind: 'date', to: '2026-12-28' }, row)).toBe(false);
    expect(keeps(col, { kind: 'date', from: '2026-01-01' }, { at: null })).toBe(false);
    vi.restoreAllMocks();
  });

  it('the calendar marks today on that clock, and opens on it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // the last hour of the year for UTC, the new one in Madrid
    vi.setSystemTime(new Date('2026-12-31T23:30:00Z'));
    for (const [zone, day] of [
      ['UTC', '31'],
      ['Europe/Madrid', '1'],
    ]) {
      vi.spyOn(Time, 'zone').mockReturnValue(zone);
      const el = document.createElement('div');
      const app = createApp({ render: () => h(VueDatePicker, { inline: true, ...dayCalendar() }) });
      app.mount(el);
      await nextTick();
      expect([...el.querySelectorAll('.dp--today')].map((cell) => cell.textContent.trim())).toEqual([day]);
      app.unmount();
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('values unticked or not matching the search ; a tick by yes or no', () => {
    expect(keeps({ key: 'a' }, { kind: 'values', hidden: new Set(['x']) }, { a: 'x' })).toBe(false);
    expect(keeps({ key: 'a' }, { kind: 'values', hidden: new Set(['–']) }, { a: null })).toBe(false);
    expect(keeps({ key: 'a' }, { kind: 'values', text: 'WEB' }, { a: 'web1' })).toBe(true);
    expect(keeps({ key: 'a', type: 'checkbox' }, { kind: 'values', hidden: new Set(['No']) }, { a: 0 })).toBe(false);
    expect(isFiltered(noFilter())).toBe(false);
    expect(isFiltered({ ...noFilter(), text: '  ' })).toBe(false);
  });
});

describe('the menus of a table', () => {
  const rows = [
    { host: 'web1', state: 'ok', n: 1 },
    { host: 'web2', state: 'failed', n: 20 },
    { host: 'db1', state: 'ok', n: 3 },
  ];
  const all = [
    { key: 'host', label: 'Host' },
    { key: 'state', label: 'State' },
    { key: 'n', label: 'N' },
    { key: 'caret', label: '' },
  ];
  let columns, table, th;
  beforeEach(() => {
    columns = ref(all);
    table = useColumnMenus({ columns: () => columns.value, rows: () => rows, textOf });
    th = document.createElement('th');
  });
  const click = (key) => table.headOf(all.find((c) => c.key === key)).onClick({ currentTarget: th });

  it('open by their header, close by it again ; none for a column without a name', () => {
    expect(table.headOf(all[3])).toEqual({});
    click('host');
    expect(table.menu.value).toMatchObject({
      kind: 'values',
      label: 'Host',
      values: [{ value: 'db1' }, { value: 'web1' }, { value: 'web2' }],
    });
    expect(table.headOf(all[0])['aria-expanded']).toBe('true');
    click('n');
    expect(table.menu.value.kind).toBe('number');
    click('n');
    expect(table.menu.value).toBeNull();
  });

  it('offer only the values the other filters leave, and keep the rows of all', () => {
    click('state');
    table.menu.value.onFilter({ ...noFilter(), hidden: new Set(['failed']) });
    click('host');
    expect(table.menu.value.values.map((v) => v.value)).toEqual(['db1', 'web1']);
    table.menu.value.onFilter({ ...noFilter(), text: 'web' });
    expect(table.filterRows(rows)).toEqual([rows[0]]);
    expect(table.isColumnFiltered(all[1])).toBe(true);
    // a hidden column filters nothing, until it shows again
    columns.value = [all[0], all[2]];
    expect(table.filterRows(rows)).toEqual([rows[0], rows[1]]);
  });

  it('sort both ways, and the same order again takes it off', async () => {
    click('host');
    table.menu.value.onSort(-1);
    await nextTick();
    expect([table.sortKey.value, table.sortDir.value, table.menu.value]).toEqual(['host', -1, null]);
    expect(table.headOf(all[0])['aria-sort']).toBe('descending');
    click('host');
    expect(table.menu.value.dir).toBe(-1);
    table.menu.value.onSort(-1);
    expect(table.sortKey.value).toBeNull();
  });

  it('a value that is a pill in the table is the same pill in the menu', () => {
    const rows = [{ s: 'failed' }, { s: 'success' }, { s: '' }];
    const cell = { failed: pill(PILL.red, 'Failed', 'a <tip>'), success: `${pill(PILL.green, 'Done')} <b>now</b>` };
    const pillsOf = (col, htmlOf) => {
      const table = useColumnMenus({ columns: () => [col], rows: () => rows, textOf, htmlOf });
      table.headOf(col).onClick({ currentTarget: {} });
      return table.menu.value.values.map((v) => [v.value, v.pill]);
    };
    // read from the cell's markup ; one among other words is none
    const html = (row) => cell[row.s] || '';
    const none = ['–', ''];
    expect(pillsOf({ key: 's', label: 'S' }, html)).toEqual([none, ['failed', PILL.red], ['success', '']]);
    // drawn by a component : the column says it
    const col = { key: 's', label: 'S', ...statusPillFilter((s) => s.toUpperCase(), 's') };
    expect(pillsOf(col)).toEqual([none, ['FAILED', PILL.red], ['SUCCESS', PILL.green]]);
  });

  it('a column the server filters by says its menu itself', () => {
    const onChoose = vi.fn();
    const onSorted = vi.fn();
    const actor = {
      key: 'actor',
      label: 'Actor',
      menu: { kind: 'choice', filtered: true, chosen: 'ann', values: [], onChoose },
    };
    const server = useColumnMenus({ columns: () => [actor], rows: () => [], textOf, onSorted });
    expect(server.isColumnFiltered(actor)).toBe(true);
    server.headOf(actor).onClick({ currentTarget: th });
    server.menu.value.onSort(1);
    expect(onSorted).toHaveBeenCalledTimes(1);
    server.headOf(actor).onClick({ currentTarget: th });
    server.menu.value.onChoose('bob');
    expect(onChoose).toHaveBeenCalledWith('bob');
    expect(server.menu.value).toBeNull();
  });
});
