/******************************************************************/
/*                                                                */
/*  The folder a repository reads as its root (its `path` : dev,  */
/*  envs/prod) : checked as it is typed, with the rule the server */
/*  applies (server/src/models/repo.model.js normalizeRepoPath),  */
/*  and sent as it is stored : trimmed, without a trailing slash. */
/*  Empty : the whole repository, as every one of before.         */
/*                                                                */
/******************************************************************/

// one folder of the path : letters, digits, dots, dashes and underscores, never starting with a dot
const SEGMENT = /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;
// the longest path kept (the column's size)
const MAX_LENGTH = 250;

/**
 * A repository's folder as it is stored : trimmed, its trailing slashes dropped (prod/ is prod).
 *
 * Args:
 *   value (any): the folder typed (null or undefined : none).
 *
 * Returns:
 *   string: the folder, '' for the whole repository.
 */
export function normalizeRepositoryFolder(value) {
  return String(value ?? '')
    .trim()
    .replace(/\/+$/, '');
}

/**
 * Whether a folder typed is one a repository can read as its root : relative (no leading /), each
 * part a plain name (no . nor .., no empty part, no hidden folder), at most MAX_LENGTH characters.
 * An empty one is : the whole repository.
 *
 * Args:
 *   value (any): the folder typed.
 *
 * Returns:
 *   boolean: true when it is.
 */
export function isValidRepositoryFolder(value) {
  const text = normalizeRepositoryFolder(value);
  if (!text) return true;
  if (text.startsWith('/') || text.length > MAX_LENGTH) return false;
  return text.split('/').every((part) => SEGMENT.test(part) && !part.includes('..'));
}

/**
 * Why a folder typed is refused, as a field says it under its input ; '' when it is fine.
 *
 * Args:
 *   t (function): the translation function.
 *   value (any): the folder typed.
 *
 * Returns:
 *   string: the message, or ''.
 */
export function repositoryFolderError(t, value) {
  return isValidRepositoryFolder(value) ? '' : t('settings.repositories.folderInvalid');
}
