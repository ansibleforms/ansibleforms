// ===========================================================================
// THE PUSH OF LOCAL CONTENT (the designer's sections)
// ===========================================================================
// A Designer section's Push on content still local (in no repository yet) opens one dialog
// (components/AppPushTargetDialog.vue) : the repositories of the section's usage, a New
// repository with that usage preset, and Push, which moves the content into the one chosen and
// pushes it. These are the rules the designer's page and its file sections read it by.

// each section's usage flag : what a repository is used for to take its content (the vars files
// are the forms' own, in a forms repository's vars folder)
export const SECTION_USAGE = Object.freeze({
  Forms: 'use_for_forms',
  VarsFiles: 'use_for_forms',
  Playbooks: 'use_for_playbooks',
  Workflows: 'use_for_workflows',
  Inventories: 'use_for_inventories',
  Categories: 'use_for_categories',
  Constants: 'use_for_constants',
});

/**
 * The repository a file of a files section is in : the one its first folder names (a workflow's,
 * an inventory's), else the one whose files are the section's own (prefix '') ; none : the local
 * folder.
 *
 * Args:
 *   path (string): the file, as the explorer shows it.
 *   repositories (object[]): the section's repositories ([{ name, prefix }], its listing's).
 *
 * Returns:
 *   string: the repository's name ; '' for a local file (or no file).
 */
export function repositoryOfFile(path, repositories) {
  if (!path) return '';
  const list = Array.isArray(repositories) ? repositories : [];
  const first = String(path).split('/')[0];
  return (list.find((r) => r.prefix && r.prefix === first) || list.find((r) => !r.prefix))?.name || '';
}

/**
 * Whether the categories or the constants are local : no repository holds them, and they are not
 * in a repository's base configuration either (files of the local forms folder, or the base
 * configuration kept locally : its file or the database copy).
 *
 * Args:
 *   info (object|null): the key's entry of /api/v2/config/keyfiles ({ repository, local, files }).
 *   where (object): { baseRepository (the repository the base configuration's file is in, null
 *     when local), configInDatabase (the base configuration is the database copy) }.
 *
 * Returns:
 *   boolean: true when its Push moves it into a repository.
 */
export function keyIsLocal(info, { baseRepository = null, configInDatabase = false } = {}) {
  if (!info || info.repository) return false;
  if (info.local && (info.files || []).length) return true;
  return configInDatabase || !baseRepository;
}

/**
 * The repositories a section's local content may go into, from what the page already reads : the
 * forms repositories (the forms, the vars files), the section's own repositories (the workflows) ;
 * none for the playbooks, the categories and the constants (a repository used for them would hold
 * them already : their content is not local then) nor the inventories (each repository IS one).
 *
 * Args:
 *   section (string): the designer's tab (Forms, VarsFiles, Workflows ...).
 *   from (object): { formsRepos ([{ name, forms }], /api/v2/forms-repos), listingRepositories
 *     ([{ name }], the files section's listing) }.
 *
 * Returns:
 *   string[]: the names, each once.
 */
export function pushTargetChoices(section, { formsRepos = [], listingRepositories = [] } = {}) {
  let names = [];
  if (section === 'Forms' || section === 'VarsFiles') names = formsRepos.filter((r) => r.forms).map((r) => r.name);
  else if (section === 'Workflows') names = listingRepositories.map((r) => r.name);
  return [...new Set(names.filter(Boolean))];
}
