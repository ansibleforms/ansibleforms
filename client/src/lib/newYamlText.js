/******************************************************************/
/*                                                                */
/*  The start of a YAML file the app creates : the document       */
/*  start marker (---), as Ansible and yamllint want it. Never    */
/*  the end marker (...). An existing file keeps the start it     */
/*  has, with or without it ; a file saved whole from what the    */
/*  user typed is saved as typed. The server's twin is            */
/*  newYamlText in server/src/lib/repoObjects/yamlFile.js.        */
/*                                                                */
/******************************************************************/

// a document start marker (---) on its own or followed by a space, a tab or a comment, after the
// byte order mark, the empty lines, the comments and the directives (%YAML 1.2) above it
const DOC_START = /^\uFEFF?(?:[ \t]*(?:#[^\n]*)?\r?\n|%[^\n]*\r?\n)*---(?:[ \t]|\r?\n|$)/;

/**
 * Whether a YAML text starts its document with the start marker (---) : comments, empty lines and
 * directives may come before it.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   boolean: true when it does.
 */
export function hasYamlStart(text) {
  return DOC_START.test(String(text ?? ''));
}

/**
 * The text of a YAML file the app creates : it starts with the document start marker (---) ; a
 * text that has one already is left as it is.
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   string: the text, starting with '---'.
 */
export function newYamlText(text) {
  const body = String(text ?? '');
  return hasYamlStart(body) ? body : `---\n${body}`;
}
