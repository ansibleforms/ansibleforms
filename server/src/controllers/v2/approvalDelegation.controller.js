"use strict";
// ===========================================================================
// APPROVAL DELEGATIONS : the API
// ===========================================================================
// Settings > Access > Delegations (every delegation, for who sees the settings) and Profile >
// Approvals (a user's own, and those to them). A delegation of the delegations repository is
// written to its entry too (lib/repoObjects), as every repository-backed object ; on the profile
// it is read only, changed in its repository.

import ApprovalDelegation, { refOf, userRef, principalOf, mayDelegate, DELEGATION_OPTION, configRoles, roleNamesOf } from "../../models/approvalDelegation.model.js";
import RestResult from "../../models/restResult.model.v2.js";
import Errors from "../../lib/errors.js";
import i18n from "../../lib/i18n.js";
import { publicError } from "./publicError.js";
import RepoObjects from "../../lib/repoObjects/index.js";
import { assertMayDelegateFor, withLocked } from "../../lib/accessRights.js";

// ===========================================================================
// HELPERS
// ===========================================================================

/**
 * The fields a request may set on a delegation : never where it comes from.
 *
 * Args:
 *   body (object): the request's body.
 *
 * Returns:
 *   object: { user, delegate_type, delegate_to, start, end, comment }, those given.
 */
function fieldsOf(body = {}) {
  const out = {};
  for (const k of ["user", "delegate_type", "delegate_to", "start", "end", "comment"]) if (body[k] !== undefined) out[k] = body[k];
  return out;
}

/**
 * A delegation, refused when missing.
 *
 * Args:
 *   req (object): the request.
 *   id (string): its id.
 *
 * Returns:
 *   Promise<object>: the row.
 *
 * Raises:
 *   Errors.NotFoundError: no such delegation.
 */
async function rowOf(req, id) {
  const row = await ApprovalDelegation.findById(id);
  if (!row) throw new Errors.NotFoundError(i18n.t(req, "resources.delegationNotFound"));
  return row;
}

/**
 * Makes a delegation, written to the delegations repository when there is one.
 *
 * Args:
 *   req (object): the request.
 *   data (object): the delegation.
 *
 * Returns:
 *   Promise<object>: the delegation made.
 */
async function make(req, data) {
  const id = await RepoObjects.holding("delegations", async () => {
    const id = await ApprovalDelegation.create(data, { by: refOf(req.user.user) });
    await RepoObjects.appCreated("delegations", id);
    return id;
  });
  const row = await ApprovalDelegation.findById(id);
  return row;
}

/**
 * Removes a delegation, its repository's entry too.
 *
 * Args:
 *   req (object): the request.
 *   before (object): the delegation.
 */
async function remove(req, before) {
  await RepoObjects.holding(
    [],
    async () => {
      await ApprovalDelegation.delete(before.id);
      if (before.repository) await RepoObjects.appDeleted("delegations", before);
    },
    before,
  );
}

// ===========================================================================
// SETTINGS > ACCESS > DELEGATIONS
// ===========================================================================

const find = async (req, res) => {
  try {
    // those of users with more rights than a user with only Settings > Access : locked
    const rows = await withLocked(req, await ApprovalDelegation.findAll(), async (row, limits) => {
      const user = await principalOf(row.user);
      return user.known && limits.mayUser(row.user, user.groups);
    });
    return res.json(RestResult.list(rows));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const findById = async (req, res) => {
  try {
    return res.json(RestResult.single(await rowOf(req, req.params.id)));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const create = async (req, res) => {
  try {
    await assertMayDelegateFor(req, [userRef(req.body?.user)]);
    const row = await make(req, fieldsOf(req.body));
    return res.status(201).json(RestResult.single({ message: i18n.t(req, "resources.delegationAdded"), id: row.id }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const update = async (req, res) => {
  try {
    const before = await rowOf(req, req.params.id);
    await assertMayDelegateFor(req, [before.user, req.body?.user !== undefined ? userRef(req.body.user) : null]);
    await RepoObjects.holding(
      [],
      async () => {
        await ApprovalDelegation.update(fieldsOf(req.body), req.params.id);
        if (before.repository) await RepoObjects.appUpdated("delegations", before, req.params.id);
      },
      before,
    );
    return res.json(RestResult.single({ message: i18n.t(req, "success.updated", { resource: "Approval delegation" }) }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const deleteOne = async (req, res) => {
  try {
    const before = await rowOf(req, req.params.id);
    await assertMayDelegateFor(req, [before.user]);
    await remove(req, before);
    return res.json(RestResult.single({ message: i18n.t(req, "resources.delegationRemoved") }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

// ===========================================================================
// PROFILE > APPROVALS
// ===========================================================================

// the user's own delegations and those to them that have not ended, and whether their roles let
// them delegate
const findMine = async (req, res) => {
  try {
    const user = req.user.user;
    const { mine, toMe, today } = await ApprovalDelegation.findFor(user);
    return res.json(
      RestResult.single({
        mine,
        toMe,
        today,
        allowed: mayDelegate(user),
        option: DELEGATION_OPTION,
      }),
    );
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

// the names of the app's roles, for any signed-in user : what a delegation to a role picks from ;
// the names only ({ name } each, as the dropdowns read a list), never a role's options, groups or
// users
const roleNames = async (req, res) => {
  try {
    return res.json(RestResult.list(roleNamesOf(await configRoles()).map((name) => ({ name }))));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

// a delegation of the user's own : their user, whatever the body says
const createMine = async (req, res) => {
  try {
    const user = req.user.user;
    if (!mayDelegate(user)) throw new Errors.AccessDeniedError(i18n.t(req, "resources.delegationNotAllowed"));
    const row = await make(req, { ...fieldsOf(req.body), user: refOf(user) });
    return res.status(201).json(RestResult.single({ message: i18n.t(req, "resources.delegationAdded"), id: row.id }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

// removes one of the user's own ; one of a repository or the seed is changed there
const deleteMine = async (req, res) => {
  try {
    const before = await rowOf(req, req.params.id);
    if (before.user !== refOf(req.user.user)) throw new Errors.AccessDeniedError(i18n.t(req, "resources.delegationNotYours"));
    if (before.repository) throw new Errors.AccessDeniedError(i18n.t(req, "resources.delegationInRepository", { repository: before.repository }));
    await remove(req, before);
    return res.json(RestResult.single({ message: i18n.t(req, "resources.delegationRemoved") }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

export default { find, findById, create, update, delete: deleteOne, findMine, createMine, deleteMine, roleNames };
