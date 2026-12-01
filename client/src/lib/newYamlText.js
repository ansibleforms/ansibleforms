/******************************************************************/
/*                                                                */
/*  The start of a YAML file the app creates : the document       */
/*  start marker (---), as Ansible and yamllint want it. Never    */
/*  the end marker (...). A file the user saves gets it on the    */
/*  server (savedYamlText), which answers with the text written : */
/*  the editor then shows it. The server's twin is newYamlText    */
/*  in server/src/lib/repoObjects/yamlFile.js.                    */
/*                                                                */
/******************************************************************/

// a document start marker (---) on its own or followed by a space, a tab or a comment, after the
// byte order mark, the empty lines, the comments and the directives (%YAML 1.2) above it ; a
// line's text never takes its \r, so each line is matched one way only (no slow backtracking)
const DOC_START = /^\uFEFF?(?:[ \t]*(?:#[^\r\n]*)?\r?\n|%[^\r\n]*\r?\n)*---(?:[ \t]|\r?\n|$)/;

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

/**
 * The texts of a file once saved whole : the server answers with the text it wrote (a YAML file
 * given the document start marker, ---), which is the saved text from then on ; the editor shows
 * it while it still has the text sent, so the file is not seen as changed, and keeps what was typed
 * during the save.
 *
 * Args:
 *   sent (string): the text the save sent.
 *   shown (string): the editor's text now.
 *   written (string|undefined): the text the server wrote ; none : the text sent.
 *
 * Returns:
 *   object: { saved (the file's text now), shown (the editor's text) }.
 */
export function savedTexts(sent, shown, written) {
  const saved = typeof written === 'string' ? written : sent;
  return { saved, shown: shown === sent ? saved : shown };
}
