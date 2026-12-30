import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { linkify, hasLink, trimUrl, hrefOf, isSafeUrl, openInlineLink } from '@/lib/linkify';

// DOMPurify does not run reliably under happy-dom (html-sanitizer.test.js asserts its
// configuration for that reason) : the sanitizer is the second wall, linkify's own escaping
// the first, and that is what these tests check, the sanitizer passing the HTML through
vi.mock('@/lib/HtmlSanitizer', () => ({ sanitize: (html) => html }));

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../src', file), 'utf8');

// the anchors of some HTML, as the browser reads them
function anchors(html, selector = 'a') {
  const div = document.createElement('div');
  div.innerHTML = html;
  return [...div.querySelectorAll(selector)];
}

describe('linkify', () => {
  it('makes a bare url a link, opening in a new tab', () => {
    const [a, ...rest] = anchors(linkify('See https://wiki.example.com/vlans for the list'));
    expect(rest).toHaveLength(0);
    expect(a.getAttribute('href')).toBe('https://wiki.example.com/vlans');
    expect(a.textContent).toBe('https://wiki.example.com/vlans');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
    expect(a.getAttribute('rel')).toContain('noreferrer');
  });

  it('leaves the punctuation after a url outside it', () => {
    for (const [text, href, after] of [
      ['Read https://x.example/a.', 'https://x.example/a', '.'],
      ['Read https://x.example/a, then go', 'https://x.example/a', ', then go'],
      ['(see https://x.example/a)', 'https://x.example/a', ')'],
      ['Really https://x.example/a?!', 'https://x.example/a', '?!'],
    ]) {
      const div = document.createElement('div');
      div.innerHTML = linkify(text);
      expect(div.querySelector('a').getAttribute('href')).toBe(href);
      expect(div.textContent.endsWith(after)).toBe(true);
    }
  });

  it('keeps a query, a fragment and balanced parentheses in the url', () => {
    expect(anchors(linkify('https://x.example/s?q=a&b=c#top'))[0].getAttribute('href')).toBe(
      'https://x.example/s?q=a&b=c#top',
    );
    expect(anchors(linkify('https://en.wikipedia.org/wiki/Ansible_(software).'))[0].getAttribute('href')).toBe(
      'https://en.wikipedia.org/wiki/Ansible_(software)',
    );
    expect(trimUrl('https://x.example/a)')).toEqual(['https://x.example/a', ')']);
  });

  it('makes [label](url) a link showing the label', () => {
    const [a] = anchors(linkify('Ask in [the VLAN list](https://wiki.example.com/vlans).'));
    expect(a.textContent).toBe('the VLAN list');
    expect(a.getAttribute('href')).toBe('https://wiki.example.com/vlans');
    expect(a.getAttribute('target')).toBe('_blank');
    const [w] = anchors(linkify('[Ansible](https://en.wikipedia.org/wiki/Ansible_(software))'));
    expect(w.getAttribute('href')).toBe('https://en.wikipedia.org/wiki/Ansible_(software)');
  });

  it('makes a mailto link only as [label](mailto:...)', () => {
    const [a] = anchors(linkify('Write to [the DBAs](mailto:dba@example.com).'));
    expect(a.getAttribute('href')).toBe('mailto:dba@example.com');
    expect(anchors(linkify('Write to mailto:dba@example.com'))).toHaveLength(0);
  });

  it('renders two links on one line', () => {
    const list = anchors(linkify('https://a.example and [b](https://b.example)'));
    expect(list.map((a) => a.getAttribute('href'))).toEqual(['https://a.example', 'https://b.example']);
  });

  it('keeps javascript:, data: and ftp: as text', () => {
    for (const text of [
      '[click](javascript:alert(1))',
      '[img](data:text/html;base64,PHNjcmlwdD4=)',
      'ftp://files.example/x',
      '[files](ftp://files.example/x)',
      'javascript:alert(1)',
    ]) {
      const div = document.createElement('div');
      div.innerHTML = linkify(text);
      expect(div.querySelectorAll('a')).toHaveLength(0);
      expect(div.textContent).toBe(text);
    }
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('https://x.example')).toBe(true);
  });

  it('escapes HTML, so it stays text', () => {
    for (const text of ['<b>bold</b>', '<img src=x onerror=alert(1)>', '<script>alert(1)</script>']) {
      const div = document.createElement('div');
      div.innerHTML = linkify(text);
      expect(div.children).toHaveLength(0);
      expect(div.textContent).toBe(text);
    }
    // inside a link's label too
    const [a] = anchors(linkify('[<img src=x onerror=alert(1)>](https://x.example)'));
    expect(a.children).toHaveLength(0);
    expect(a.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('cannot be broken out of by a quote in the url', () => {
    const div = document.createElement('div');
    div.innerHTML = linkify('https://x.example/"onmouseover="alert(1)');
    const a = div.querySelector('a');
    expect(a.getAttribute('href')).toBe('https://x.example/');
    expect(a.hasAttribute('onmouseover')).toBe(false);
  });

  it('escapes a value a $(field) placeholder filled in, its url a link', () => {
    // the help "Ticket: $(ticket)" with "<b>x</b> https://evil.example" typed in the field
    const div = document.createElement('div');
    div.innerHTML = linkify('Ticket: <b>x</b> https://evil.example');
    expect(div.querySelectorAll('b')).toHaveLength(0);
    expect(div.textContent).toBe('Ticket: <b>x</b> https://evil.example');
    const a = div.querySelector('a');
    expect(a.getAttribute('href')).toBe('https://evil.example');
    expect(a.getAttribute('target')).toBe('_blank');
  });

  it('leaves a text without a link as it is', () => {
    expect(hasLink('Pick the VLAN of the server.')).toBe(false);
    expect(hasLink('See https://x.example')).toBe(true);
    expect(hasLink('[a](https://x.example)')).toBe(true);
    expect(hasLink('[a](ftp://x.example)')).toBe(false);
    expect(linkify('a < b & c')).toBe('a &lt; b &amp; c');
    expect(linkify(null)).toBe('');
    expect(linkify(42)).toBe('42');
  });
});

describe('linkify with an HTML link', () => {
  it('makes an <a href> link again, opening in a new tab', () => {
    const [a, ...rest] = anchors(linkify('See <a href="https://wiki.example.com/vlans">the list</a>.'));
    expect(rest).toHaveLength(0);
    expect(a.getAttribute('href')).toBe('https://wiki.example.com/vlans');
    expect(a.textContent).toBe('the list');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('reads single quotes, no quotes and the href among other attributes', () => {
    expect(anchors(linkify("<a href='https://x.example/a?b=1&amp;c=2'>x</a>"))[0].getAttribute('href')).toBe(
      'https://x.example/a?b=1&c=2',
    );
    expect(anchors(linkify('<a href=https://x.example>x</a>'))[0].getAttribute('href')).toBe('https://x.example');
    const [a] = anchors(
      linkify('<a class="big" onclick="alert(1)" target="_self" href="https://x.example" style="color:red">x</a>'),
    );
    expect(a.getAttribute('href')).toBe('https://x.example');
    expect([...a.attributes].map((x) => x.name).sort()).toEqual(['href', 'rel', 'target']);
    expect(a.getAttribute('target')).toBe('_blank');
    expect(hrefOf('data-href="https://no.example" title="t"')).toBe('');
  });

  it('keeps an unsafe or missing href as text, the whole tag', () => {
    for (const text of [
      '<a href="javascript:alert(1)">x</a>',
      "<a href='data:text/html,x'>x</a>",
      '<a name="top">x</a>',
      '<a href="ftp://files.example">x</a>',
    ]) {
      const div = document.createElement('div');
      div.innerHTML = linkify(text);
      expect(div.querySelectorAll('a')).toHaveLength(0);
      expect(div.textContent).toBe(text);
      expect(hasLink(text)).toBe(false);
    }
  });

  it('keeps a tag in its label as text', () => {
    const [a] = anchors(linkify('<a href="https://x.example"><b>bold</b> <img src=x onerror=alert(1)></a>'));
    expect(a.children).toHaveLength(0);
    expect(a.textContent).toBe('<b>bold</b> <img src=x onerror=alert(1)>');
  });

  it('keeps an unclosed <a> as text', () => {
    const div = document.createElement('div');
    div.innerHTML = linkify('<a href="https://x.example">never closed');
    expect(div.querySelectorAll('a')).toHaveLength(0);
    expect(div.textContent).toBe('<a href="https://x.example">never closed');
  });

  it('mixes the three kinds on one line', () => {
    const list = anchors(
      linkify('Docs https://a.example, [b](https://b.example) or <a href="https://c.example">c</a>.'),
    );
    expect(list.map((a) => [a.getAttribute('href'), a.textContent])).toEqual([
      ['https://a.example', 'https://a.example'],
      ['https://b.example', 'b'],
      ['https://c.example', 'c'],
    ]);
  });

  it('is a span on a tile too', () => {
    const html = linkify('<a href="https://x.example">x</a>', { inline: true });
    expect(anchors(html)).toHaveLength(0);
    expect(anchors(html, '.af-inline-link')[0].getAttribute('data-href')).toBe('https://x.example');
  });
});

describe('linkify inside a link (a form tile)', () => {
  it('makes spans standing for links, not anchors', () => {
    const html = linkify('See [the wiki](https://wiki.example.com) or https://x.example.', { inline: true });
    expect(anchors(html)).toHaveLength(0);
    const spans = anchors(html, '.af-inline-link');
    expect(spans.map((s) => s.getAttribute('data-href'))).toEqual(['https://wiki.example.com', 'https://x.example']);
    expect(spans[0].getAttribute('role')).toBe('link');
    expect(spans[0].getAttribute('tabindex')).toBe('0');
    expect(spans[0].textContent).toBe('the wiki');
  });

  it('opens one in a new tab, without the click reaching the tile', () => {
    const div = document.createElement('div');
    div.innerHTML = linkify('[wiki](https://wiki.example.com)', { inline: true });
    const span = div.querySelector('.af-inline-link');
    const open = vi.fn();
    const event = { type: 'click', target: span, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(openInlineLink(event, open)).toBe(true);
    expect(open).toHaveBeenCalledWith('https://wiki.example.com', '_blank', 'noopener,noreferrer');
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
  });

  it('lets a click elsewhere on the tile through, and opens on Enter only', () => {
    const div = document.createElement('div');
    div.innerHTML = linkify('plain [wiki](https://wiki.example.com)', { inline: true });
    const open = vi.fn();
    const outside = { type: 'click', target: div, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(openInlineLink(outside, open)).toBe(false);
    expect(outside.stopPropagation).not.toHaveBeenCalled();
    const span = div.querySelector('.af-inline-link');
    expect(openInlineLink({ type: 'keydown', key: 'Tab', target: span }, open)).toBe(false);
    const enter = { type: 'keydown', key: 'Enter', target: span, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(openInlineLink(enter, open)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('refuses a span whose address is not safe', () => {
    const div = document.createElement('div');
    div.innerHTML = '<span class="af-inline-link" data-href="javascript:alert(1)">x</span>';
    const open = vi.fn();
    const event = { type: 'click', target: div.firstChild, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(openInlineLink(event, open)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('where links render', () => {
  it('in every help line a form field draws', () => {
    for (const file of [
      'components/BsInputForForm.vue',
      'components/AppListField.vue',
      'components/BsYamlEditor.vue',
    ]) {
      const src = read(file);
      expect(src, file).toContain('<AppLinkedText :text="help" />');
      expect(src, file).not.toMatch(/\{\{\s*help\s*\}\}/);
    }
    const form = read('components/AppForm.vue');
    expect(form).toContain('<AppLinkedText :text="helpOf(field.name)" />');
    // one helper for the help with or without placeholders, no repeated ternary
    expect(form).not.toContain("typeof fieldHelp[field.name] === 'object'");
  });

  it("in a server setting's help, and in no other settings field's : their addresses are examples", () => {
    expect(read('components/AppEnvSettings.vue')).toMatch(/:help="envHelp\(e\)"\s+helpLinks/);
    const input = read('components/BsInput.vue');
    expect(input).toContain('helpLinks: { type: Boolean, default: false }');
    expect(input).toContain('<AppLinkedText :text="help" :links="helpLinks" />');
  });

  it("in a form's tile, as spans (the tile is a link), and as text in the list", () => {
    const index = read('pages/index.vue');
    expect(index).toContain('<AppLinkedText :text="form.description" inline />');
    expect(index).toMatch(/af-desc-cell[\s\S]{0,120}\{\{ form\.description \}\}/);
  });
});
