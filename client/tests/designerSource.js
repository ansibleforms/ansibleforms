/******************************************************************/
/*  designerSource : the designer's source as the source-reading  */
/*  tests read it, whatever file each part now lives in : the     */
/*  page (pages/designer.vue), its sections' components and the   */
/*  composables of the configuration they share.                  */
/******************************************************************/
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));

// the designer's files, the page first
export const DESIGNER_FILES = [
  'pages/designer.vue',
  'components/AppFormsSection.vue',
  'components/AppKeySection.vue',
  'components/AppCategoriesSection.vue',
  'components/AppConstantsSection.vue',
  'components/AppAddConstantDialog.vue',
  'composables/useDesignerConfig.js',
  'composables/useKeyFiles.js',
];

/**
 * One file of the client's source.
 *
 * Args:
 *   file (string): its path under src/.
 *
 * Returns:
 *   string: its text.
 */
export function readSource(file) {
  return readFileSync(path.join(here, '..', 'src', file), 'utf8');
}

/**
 * The designer's source : every one of its files, one after the other.
 *
 * Returns:
 *   string: their texts, joined.
 */
export function designerSource() {
  return DESIGNER_FILES.map(readSource).join('\n');
}

/**
 * The body of a function in a source : from its name to its closing brace, the one at the indent
 * of the line it starts on (a function of a composable is indented, a page's is not).
 *
 * Args:
 *   src (string): the source.
 *   name (string): what the function starts with ('function saveForms(', 'async function load').
 *
 * Returns:
 *   string: the function, '' when it is not found.
 */
export function fnBody(src, name) {
  const start = src.indexOf(name);
  if (start < 0) return '';
  const lineStart = src.lastIndexOf('\n', start) + 1;
  const indent = src.slice(lineStart, start).match(/^\s*/)[0];
  const end = src.indexOf(`\n${indent}}`, start);
  return src.slice(start, end < 0 ? undefined : end);
}
