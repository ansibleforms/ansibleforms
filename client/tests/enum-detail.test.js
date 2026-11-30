// An enum row's detail (issue #1606, master/detail) : `detailView` none, row (opened under the row
// by its info icon) or split (the row clicked, on the right ; a dropdown shows it as row) ;
// `detailTemplate` markdown with $(column) placeholders, the row's values encoded and the html
// sanitized ; without a template the row on its side (`detailColumns`).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { valueText, fillTemplate, renderDetail, detailEntries } from '@/lib/enumDetail';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');

const SERVER = {
  name: 'web01',
  os: 'rhel9',
  owner: { name: 'ops', mail: 'ops@example.com' },
  disks: [
    { dev: 'sda', gb: 50 },
    { dev: 'sdb', gb: 200, ssd: true },
  ],
  tags: ['prod', 'dmz'],
  notes: null,
};

describe('a template filled from the row', () => {
  it('its columns, a path deeper, the row itself', () => {
    expect(fillTemplate('$(name) on $(os)', SERVER)).toBe('web01 on rhel9');
    expect(fillTemplate('$(owner.name) / $(disks[1].dev)', SERVER)).toBe('ops / sdb');
    expect(fillTemplate('item $(.)', 'apple')).toBe('item apple');
  });

  it('an object or a list as JSON (encoded), nothing as empty, a path the row lacks left as it was', () => {
    expect(fillTemplate('$(tags)', SERVER)).toBe('[&#34;prod&#34;,&#34;dmz&#34;]');
    expect(fillTemplate('[$(notes)]', SERVER)).toBe('[]');
    expect(fillTemplate('$(missing) $(owner.nothing.deeper)', SERVER)).toBe('$(missing) $(owner.nothing.deeper)');
    expect(fillTemplate('', SERVER)).toBe('');
  });

  it("a row's values encoded : data never becomes markup", () => {
    const row = { name: '<img src=x onerror=alert(1)>' };
    expect(fillTemplate('$(name)', row)).not.toContain('<img');
    const html = renderDetail('**$(name)**', row);
    expect(html).not.toMatch(/<img/);
    expect(html).toContain('<strong>');
  });

  // DOMPurify needs a full browser DOM to strip anything (see xss-security.test.js) : what is checked
  // here is that the template only reaches the page through the app's one sanitized markdown path
  it("the template's own html : only through renderMarkdown (showdown, then HtmlSanitizer)", () => {
    const lib = read('src/lib/enumDetail.js');
    expect(lib).toMatch(/import \{ renderMarkdown \} from '@\/lib\/markdown';/);
    expect(lib).toMatch(/return renderMarkdown\(fillTemplate\(template, row\)\);/);
    expect(read('src/lib/markdown.js')).toMatch(/return sanitize\(converter\.makeHtml/);
    expect(renderDetail('# $(name)', SERVER)).toContain('web01');
  });
});

describe('the row on its side', () => {
  it('all its columns, a list of objects as a small table, the rest as text', () => {
    const entries = detailEntries(SERVER);
    expect(entries.map((e) => e.key)).toEqual(['name', 'os', 'owner', 'disks', 'tags', 'notes']);
    const disks = entries.find((e) => e.key === 'disks');
    expect(disks.kind).toBe('table');
    expect(disks.columns).toEqual(['dev', 'gb', 'ssd']);
    expect(disks.rows).toEqual([
      ['sda', '50', ''],
      ['sdb', '200', 'true'],
    ]);
    expect(entries.find((e) => e.key === 'owner').text).toBe('{"name":"ops","mail":"ops@example.com"}');
    expect(entries.find((e) => e.key === 'tags').text).toBe('["prod","dmz"]');
    expect(entries.find((e) => e.key === 'notes').text).toBe('');
  });

  it('detailColumns : those, in their order, the ones the row lacks left out', () => {
    expect(detailEntries(SERVER, ['os', 'name', 'nope']).map((e) => e.key)).toEqual(['os', 'name']);
  });

  it('a row that is not an object : itself ; nothing : nothing', () => {
    expect(detailEntries('apple')).toEqual([{ key: '', kind: 'text', text: 'apple' }]);
    expect(detailEntries(null)).toEqual([]);
    expect(valueText(0)).toBe('0');
  });
});

describe('the table and the field', () => {
  const table = read('src/components/BsInputSelectAdvancedTable.vue');
  const detail = read('src/components/BsInputSelectAdvancedDetail.vue');

  it("row : the info icon opens the detail under the row, its click stopped (the row's selects)", () => {
    expect(table).toMatch(/<td v-if="isRowDetail" class="af-detail-toggle" @click\.stop="toggleDetail\(v\.index\)">/);
    expect(table).toMatch(/<tr v-if="isRowDetail && openDetails\[v\.index\]" class="af-detail-row" @click\.stop>/);
    // the header keeps the icon's column, so the columns stay over theirs
    expect(table.match(/<th v-if="isRowDetail" class="af-detail-toggle"><\/th>/g)).toHaveLength(2);
  });

  it('split : the row clicked shows its detail on the right, selectable or not, read only too', () => {
    expect(table).toMatch(/@mousedown="detailIndex = v\.index"/);
    expect(table).toMatch(/@click="disabled \? null : select\(v\.index\)"/);
    expect(table).toMatch(/<div v-if="isSplit" class="af-split-detail">/);
    expect(table).toMatch(/t\('form\.enumDetailHint'\)/);
  });

  it('a dropdown shows split as row ; the field passes the three properties down', () => {
    const adv = read('src/components/BsInputSelectAdvanced.vue');
    expect(adv).toMatch(/:detailView="detailView === 'split' \? 'row' : detailView"/);
    const form = read('src/components/AppForm.vue');
    expect(form).toMatch(/:detailView="field\.detailView \|\| 'none'"/);
    expect(form).toMatch(/:detailTemplate="field\.detailTemplate \|\| ''"/);
    expect(form).toMatch(/:detailColumns="field\.detailColumns \|\| \[\]"/);
  });

  it('the detail renders a template only through renderDetail (encoded, sanitized), the rest as text', () => {
    expect(detail).toMatch(/v-html="html"/);
    expect(detail).toMatch(/renderDetail\(props\.template, props\.value\)/);
    expect(detail.match(/v-html/g)).toHaveLength(1);
  });
});
