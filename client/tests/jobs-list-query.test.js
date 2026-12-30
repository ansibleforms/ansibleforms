// What the jobs list asks the server (lib/jobsListQuery.js) : the page's words go with the question, a
// hidden column neither searches nor filters, and the values left out never make the address too long.
import { describe, it, expect, vi } from 'vitest';
import Time from '@/lib/Time';
import { noFilter } from '@/lib/columnFilter';
import { JOB_STATUSES, filterAsked, jobsListQuery } from '@/lib/jobsListQuery';

const words = { success: 'Correcto', failed: 'Fallido', running: 'En curso' };
const says = { t: () => 'prueba', statusText: (s) => words[s] || s };
const list = (more) => ({ status: null, search: '', columns: ['id', 'form', 'status'], filters: {}, ...more });
const values = (more) => ({ ...noFilter('values'), ...more });

describe("the jobs list's question", () => {
  it('without anything asked : only how the page shows a job', () => {
    expect(jobsListQuery(list(), says)).toEqual({
      check: 'prueba',
      timezone: Time.zone(),
      dateFormat: Time.datePattern(),
    });
  });

  it('a search : in the columns shown, with the statuses whose name holds it', () => {
    const query = jobsListQuery(list({ search: ' corr ' }), says);
    expect(query).toMatchObject({ search: 'corr', columns: 'id,form,status', statuses: 'success' });
  });

  it('the order, and the filters of the columns shown only', () => {
    const filters = {
      form: values({ hidden: new Set(['Deploy']) }),
      id: { ...noFilter('number'), from: '5' },
      user: values({ text: 'x' }),
    };
    const query = jobsListQuery(list({ filters, sortKey: 'form', sortDir: -1, status: 'failed' }), says);
    expect(query).toMatchObject({ sort: 'form', dir: 'desc', status: 'failed' });
    expect(JSON.parse(query.filters)).toEqual({ form: { hidden: ['Deploy'], text: '' }, id: { from: '5', to: '' } });
  });

  it('a text in the Status menu leaves out the statuses whose name does not hold it', () => {
    const { hidden } = filterAsked('status', values({ text: 'corr' }), says.statusText);
    expect(hidden).toEqual(JOB_STATUSES.filter((s) => s !== 'success'));
  });

  it('very many values left out : those kept are sent instead', () => {
    const offered = Array.from({ length: 400 }, (_, i) => `A form with a long name ${i}`);
    const hidden = new Set(offered.slice(1));
    expect(filterAsked('form', values({ hidden }), says.statusText, offered)).toEqual({ only: [offered[0]], text: '' });
  });

  it("a time copied from the list is found without its clock's name", () => {
    vi.spyOn(Time, 'clockNames').mockReturnValue(['cet', 'cest']);
    expect(Time.withoutClock('2026-12-29 10:00:00 CET')).toBe('2026-12-29 10:00:00');
    expect(Time.withoutClock('CET')).toBe('CET');
    expect(Time.withoutClock('deploy web')).toBe('deploy web');
  });
});
