// Ascender's conditional links on the workflow graph (#1533) : drawn as Ascender draws them, a solid
// amber line whatever their trigger, no diamond ; the line hovered shows the condition, and it and
// its two nodes stand out as a hovered node's links do ; the legend says "on condition".
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { LINK_COLORS } from '@/lib/workflowEdges';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, '../src/components/AppAwxWorkflow.vue'), 'utf8');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];

describe('a conditional link', () => {
  it('is amber, its own colour, whatever its trigger', () => {
    // the colours every workflow graph shares (lib/workflowEdges.js)
    expect(LINK_COLORS.condition).toBe('var(--bs-warning)');
    expect(source).toContain('const edgeColors = LINK_COLORS;');
    expect(source).toContain(':stroke="edgeColors[l.type]"');
    expect(source).not.toContain('edgeColors[l.trigger]');
  });

  it('is a solid line without a diamond', () => {
    expect(source).not.toMatch(/l\.type === 'condition' \? '6 4'/);
    expect(source).not.toMatch(/rotate\(45/);
    expect(source).not.toContain('legend-dashed');
  });

  it('shows its condition when its line is hovered', () => {
    const hit = source.match(/<path\s+v-for="\(l, i\) in conditionLinks"[\s\S]*?<\/path>/)?.[0] || '';
    expect(hit).toContain(':d="l.d"');
    expect(hit).toContain('stroke="transparent"');
    expect(hit).toContain('class="awx-cond-hit"');
    expect(hit).toContain('@mouseenter="hoveredLink = l"');
    expect(hit).toContain('@mouseleave="hoveredLink = null"');
    expect(source).toMatch(/\.awx-cond-hit \{[^}]*pointer-events: stroke;/);
  });

  it('stands out when hovered, with its two nodes', () => {
    expect(source).toMatch(/const l = hoveredLink\.value;\s*if \(l\) \{[\s\S]*?nodes: new Set\(\[l\.from, l\.to\]\)/);
  });

  it('is in the legend as an amber line, "on condition" in every language', async () => {
    expect(source).toContain(':style="{ background: edgeColors.condition }"');
    for (const lang of LANGS) {
      const messages = (await import(`../src/locales/${lang}.js`)).default;
      expect(messages.workflow.conditional, lang).toBeTruthy();
    }
    expect((await import('../src/locales/en.js')).default.workflow.conditional).toBe('on condition');
  });
});
