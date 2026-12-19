// One grey for every field's icons and carets, in forms, the Designer, dialogs and settings alike :
// the icon in a field's grey box, an advanced select's caret box, a dropdown's caret and the title
// line's search all take --af-field-icon, the theme's secondary text grey. Before, the icons took
// the border's pale grey, the search its near black body colour and a dropdown Bootstrap's dark
// chevron : three greys for one kind of thing.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const override = read('styles/bootstrap-override.scss');

/**
 * Every .vue and .scss file under src.
 *
 * Args:
 *   dir (string): the folder to walk.
 *
 * Returns:
 *   string[]: their paths, relative to src.
 */
function styleFiles(dir = root) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return styleFiles(full);
    return /\.(vue|scss)$/.test(name) ? [path.relative(root, full)] : [];
  });
}

/**
 * The CSS rules of a file whose selector names .input-group-text and whose body sets a text
 * colour (color:, not background-color:).
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   string[]: those rules' selectors.
 */
function iconBoxColours(text) {
  // the comments set aside, so a selector is read alone
  const css = (text.includes('<style') ? text.slice(text.indexOf('<style')) : text)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const found = [];
  for (const m of css.matchAll(/([^{};/]+)\{([^{}]*)\}/g)) {
    if (m[1].includes('input-group-text') && /(^|[\s;])color\s*:/.test(m[2])) found.push(m[1].trim());
  }
  return found;
}

describe('one grey for the icons and carets of every field', () => {
  it('is the theme secondary text grey, on the root and on any element in a theme', () => {
    expect(override).toMatch(/:root,\s*\[data-bs-theme\]\s*\{\s*--af-field-icon: var\(--bs-secondary-color\);/);
  });

  it('colours every icon box of a field with it', () => {
    expect(override).toMatch(
      /\.input-group > \.input-group-text,\s*\.input-group > \.input-group-text\.text-gray-500 \{\s*color: var\(--af-field-icon\);/,
    );
  });

  it("draws a dropdown's caret in that grey, in the light and dark themes", () => {
    const light = override.match(/\n\.form-select \{\s*--bs-form-select-bg-img: url\("([^"]+)"\)/);
    const dark = override.match(
      /\[data-bs-theme='dark'\] \.form-select \{\s*--bs-form-select-bg-img: url\("([^"]+)"\)/,
    );
    expect(light?.[1]).toContain("stroke='%23212529' stroke-opacity='0.75'");
    expect(dark?.[1]).toContain("stroke='%23dee2e6' stroke-opacity='0.75'");
  });

  it('leaves the search box its magnifying glass in that grey, with no colour of its own', () => {
    expect(iconBoxColours(read('components/BsSearch.vue'))).toEqual([]);
  });

  it('gives no field its own icon colour, but for states and a fixed text after a field', () => {
    // the rule itself, a unit after a field (af-input-suffix), a focused or open field (active),
    // the sign-in page on its way to single sign-on (login-busy, every part greyed)
    const allowed = [
      '.input-group > .input-group-text,\n.input-group > .input-group-text.text-gray-500',
      '.input-group > .input-group-text.af-input-suffix',
      '.input-group-text.active',
      '.login-busy :deep(:is(.form-control, .input-group-text))',
    ];
    const others = styleFiles().flatMap((f) =>
      iconBoxColours(readFileSync(path.join(root, f), 'utf8'))
        .filter((s) => !allowed.includes(s) && !/^&?\.active$/.test(s) && !s.startsWith('.input-group-text {\n  &'))
        .map((s) => `${f}: ${s}`),
    );
    expect(others).toEqual([]);
  });
});
