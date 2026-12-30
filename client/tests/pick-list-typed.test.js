// A name typed in a list of one's own and not added (BsPickList, usePendingText) : added when the field is left or its
// menu closes, never lost without a word ; Escape drops it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createApp, h, nextTick, ref } from 'vue';
import Dropdown from 'bootstrap/js/dist/dropdown';
import { usePendingText } from '@/composables/usePendingText';

let app;
let value;
const find = (selector) => document.querySelector(selector);

// a field as BsPickList's : its button, its menu, the text typed and the button that adds it
const Field = {
  setup() {
    const root = ref(null);
    const typed = ref('');
    const add = () => {
      if (!typed.value) return;
      value.value += `,${typed.value}`;
      typed.value = '';
    };
    usePendingText(root, typed, add);
    return () =>
      h('div', { ref: root }, [
        h('button', { class: 'form-select', 'data-bs-toggle': 'dropdown', 'data-bs-auto-close': 'outside' }),
        h('ul', { class: 'dropdown-menu' }, [
          h('input', { type: 'text', value: typed.value, onInput: (e) => (typed.value = e.target.value) }),
          h('button', { class: 'add' }),
        ]),
      ]);
  },
};

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><a id="away" href="#">away</a>';
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  value = ref('a.com');
  app = createApp(Field);
  app.mount('#app');
});
afterEach(() => {
  app.unmount();
  vi.restoreAllMocks();
});

const type = async (text) => {
  const input = find('.dropdown-menu input');
  input.focus();
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  return input;
};
const leaveTo = (from, to) => from.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: to }));

describe('a name typed and not added', () => {
  it('is added when the field is left, not on the way to its own button', async () => {
    const input = await type('b.com');
    leaveTo(input, find('.add'));
    expect(value.value).toBe('a.com');
    leaveTo(input, find('#away'));
    expect(value.value).toBe('a.com,b.com');
    // nothing typed : nothing changes
    await nextTick();
    leaveTo(input, find('#away'));
    expect(value.value).toBe('a.com,b.com');
  });

  it('is added when the menu closes', async () => {
    const menu = Dropdown.getOrCreateInstance(find('.form-select'));
    menu.show();
    await type('b.com');
    menu.hide();
    expect(value.value).toBe('a.com,b.com');
  });

  it('is dropped with Escape, which closes the menu', async () => {
    Dropdown.getOrCreateInstance(find('.form-select')).show();
    const input = await type('b.com');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(find('.dropdown-menu').classList.contains('show')).toBe(false);
    await nextTick();
    leaveTo(input, find('#away'));
    expect(value.value).toBe('a.com');
  });

  it('stays while another window has the focus', async () => {
    document.hasFocus.mockReturnValue(false);
    leaveTo(await type('b.com'), null);
    expect(value.value).toBe('a.com');
  });
});

it('is what BsPickList does with its own', () => {
  const source = readFileSync(join(import.meta.dirname, '../src/components/BsPickList.vue'), 'utf8');
  expect(source).toMatch(/usePendingText\(root, typed, add\);/);
  expect(source).toMatch(/<template>\s*<div ref="root">/);
});
