// The form page's title bar : its star, extravars, reload and load buttons render. A bare
// <template> (no v-if, v-for or slot) is not rendered by Vue : wrapped in one, they vanished.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = readFileSync(path.join(here, '..', 'src/pages/form.vue'), 'utf8');

describe("the form's title bar", () => {
  it('holds its buttons directly, never in a bare template', () => {
    const start = page.indexOf('<div class="af-header-buttons">');
    const bar = page.slice(start, page.indexOf('\n              </div>', start));
    expect(bar).toMatch(/af-form-star-btn/);
    expect(bar).toMatch(/form\.reloadForm/);
    expect(bar).not.toMatch(/<template>\s*$/m);
  });

  it('has no bare template anywhere but its root', () => {
    expect(page.match(/^\s*<template>\s*$/gm)).toHaveLength(1);
  });
});
