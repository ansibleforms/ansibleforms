'use strict';
// The Designer's credential types (lib/credentialTypes.js) : read by every designer user, and by who
// manages the credentials made from them (the New credential dialog) ; a change (save, new, delete,
// push) with allowFormDesign, and only by the one holding the designer lock, as a change of the forms.
import RestResult from '../../models/restResult.model.v2.js';
import Lock from '../../models/lock.model.js';
import Errors from '../../lib/errors.js';
import i18n from '../../lib/i18n.js';
import CredentialTypes from '../../lib/credentialTypes.js';
import { readKeyedFile, writeKeyedFile } from '../../lib/keyedFiles.js';

/**
 * Answers 423 (and returns false) unless the caller holds the designer lock.
 *
 * Args:
 *   req (object): the request.
 *   res (object): the response.
 *
 * Returns:
 *   Promise<boolean>: true when the caller may change the types.
 */
async function holdsLock(req, res) {
  const lock = await Lock.status(req.user.user);
  if (lock.match) return true;
  res
    .status(423)
    .json(
      RestResult.error(
        i18n.t(req, 'config.designerLocked'),
        lock.free ? 'Start the designer first' : i18n.t(req, 'config.designerLockedBy', { username: lock.lock.username }),
      ),
    );
  return false;
}

/**
 * A handler answering what a step gives, an error as every endpoint answers it.
 *
 * Args:
 *   step (function): (req) => Promise of the answer.
 *   changing (boolean): true for a change : the designer lock is checked first.
 *   answer (function): how the answer is wrapped (RestResult.single, or RestResult.list).
 *
 * Returns:
 *   function: the express handler.
 */
const handler = (step, changing = false, answer = RestResult.single) => async (req, res) => {
  try {
    if (changing && !(await holdsLock(req, res))) return;
    res.json(answer(await step(req)));
  } catch (err) {
    Errors.ReturnError(res, err);
  }
};

// the file a request names (the designer's YAML tab of a file)
const fileOf = (req) => ({ usage: 'credential_types', repository: req.query.repository, file: req.query.file });

const credentialTypeController = {
  // each with how many credentials are made from it (credentials)
  list: handler(
    async () => {
      const [list, usage] = await Promise.all([CredentialTypes.listTypes(), CredentialTypes.typeUsage()]);
      return list.map((f) => ({ ...f, credentials: usage.get(f.name) || 0 }));
    },
    false,
    RestResult.list,
  ),
  repositories: handler(() => CredentialTypes.typeRepositories(), false, RestResult.list),
  get: handler((req) => CredentialTypes.getType(req.params.name)),
  // its earlier versions (the designer's Restore) : the git history of the file holding it
  history: handler((req) => CredentialTypes.typeVersions(req.params.name)),
  historyVersion: handler((req) => CredentialTypes.typeVersion(req.params.name, req.query.id)),
  // a file of them as it is on disk, whole, with the hash its save sends back (lib/keyedFiles.js)
  file: handler((req) => readKeyedFile(fileOf(req))),
  saveFile: handler((req) => writeKeyedFile(fileOf(req), req.body?.text, req.body?.hash), true),
  create: handler((req) => CredentialTypes.saveType(req.body?.type, { repository: req.body?.repository }), true),
  update: handler((req) => CredentialTypes.saveType(req.body?.type, { original: req.params.name }), true),
  remove: handler((req) => CredentialTypes.removeType(req.params.name), true),
  push: handler((req) => CredentialTypes.pushTypes(req.user?.user?.username), true),
};

export default credentialTypeController;
