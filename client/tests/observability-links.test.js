// Every link to an Observability page leads to one : an address nobody has shows the unknown page.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OBSERVABILITY_HOME, observabilityMenu } from '@/lib/settingsMenu';

const SRC = join(__dirname, '../src');
const router = readFileSync(join(SRC, 'router/index.js'), 'utf8');
// (an optional last word, the tab : the page without it)
const pages = [...router.matchAll(/path: '(\/observability\/[a-z-]+)[^']*'/g)].map((m) => m[1]);

describe('the links to the Observability pages', () => {
  it('those of the menu, one per page', () => {
    const links = observabilityMenu((key) => key).flatMap((section) => section.items.map((item) => item.link));
    expect([...links].sort()).toEqual([...pages].sort());
    expect(pages).toContain(OBSERVABILITY_HOME);
  });

  it('those written anywhere else', () => {
    // (Summary looks whether a page is there as it draws its links)
    const files = readdirSync(SRC, { recursive: true })
      .filter((f) => /\.(vue|js)$/.test(f))
      .filter((f) => !f.endsWith('summary.vue'));
    const wrong = files.flatMap((file) =>
      [...readFileSync(join(SRC, file), 'utf8').matchAll(/['"`](\/observability\/[a-z-]+)/g)]
        .filter((m) => !pages.includes(m[1]))
        .map((m) => `${file} ${m[1]}`),
    );
    expect(wrong).toEqual([]);
  });
});
