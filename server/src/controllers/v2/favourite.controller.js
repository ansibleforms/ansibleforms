"use strict";
// Favourite forms : the forms the signed-in user starred on the forms page (the star on a tile
// or a list row, and the Favourites toggle). Always the user's own : no route names another user.
import FavouriteForm from "../../models/favouriteForm.model.js";
import Form from "../../models/form.model.js";
import RestResult from "../../models/restResult.model.v2.js";
import Errors from "../../lib/errors.js";
import i18n from "../../lib/i18n.js";

// ─── helpers ─────────────────────────────────────────────────────────────────

/**
 * The names of the forms a user sees on the forms page : those their roles open, without the
 * subforms (Form.load, as the forms list endpoint reads them).
 *
 * Args:
 *   user (object): the signed-in user (req.user.user), its roles.
 *
 * Returns:
 *   Promise<Set<string>>: the form names.
 */
async function visibleForms(user) {
  const config = await Form.load(user?.roles || []);
  return new Set((config?.forms || []).map((f) => f.name));
}

/**
 * Checks that a user may star a form : one their roles open. A form they may not see is
 * refused, one that does not exist (or a subform, never on the forms page) is not found.
 *
 * Args:
 *   req (object): the request, its user and language.
 *   form (string): the form's name.
 *
 * Raises:
 *   AccessDeniedError: the form exists, but the user's roles do not open it.
 *   NotFoundError: there is no form of that name on the forms page.
 */
async function assertMaySee(req, form) {
  // step 1 : one of the user's forms
  if ((await visibleForms(req.user?.user)).has(form)) return;
  // step 2 : not theirs ; refused when it exists, else unknown (every form, no roles applied)
  const every = await Form.load(undefined);
  if ((every?.forms || []).some((f) => f.name === form)) {
    throw new Errors.AccessDeniedError(i18n.t(req, "config.favouriteFormRefused", { name: form }));
  }
  throw new Errors.NotFoundError(i18n.t(req, "config.favouriteFormNotFound", { name: form }));
}

// ─── the signed-in user's favourites ─────────────────────────────────────────

/**
 * The names of the forms the signed-in user starred and still sees : a form renamed, deleted or
 * no longer open to their roles simply drops out.
 *
 * Args:
 *   req (object): the request, its signed-in user.
 *   res (object): the response : a list of form names.
 */
const find = async (req, res) => {
  try {
    const starred = await FavouriteForm.forUser(req.user?.user);
    const visible = starred.length ? await visibleForms(req.user?.user) : new Set();
    return res.json(RestResult.list(starred.filter((name) => visible.has(name))));
  } catch (err) {
    Errors.ReturnError(res, err);
  }
};

/**
 * Stars a form for the signed-in user. Starring a starred form again changes nothing.
 *
 * Args:
 *   req (object): the request, its signed-in user and the form's name (params.form).
 *   res (object): the response : the form starred.
 */
const add = async (req, res) => {
  try {
    const form = req.params.form;
    await assertMaySee(req, form);
    await FavouriteForm.add(req.user?.user, form);
    return res.json(RestResult.single({ form, favourite: true }));
  } catch (err) {
    Errors.ReturnError(res, err);
  }
};

/**
 * Unstars a form for the signed-in user. Any name may be unstarred, also one of a form that was
 * renamed or deleted since : it only removes the user's own row, and tells nothing of the form.
 *
 * Args:
 *   req (object): the request, its signed-in user and the form's name (params.form).
 *   res (object): the response : the form unstarred.
 */
const remove = async (req, res) => {
  try {
    const form = req.params.form;
    await FavouriteForm.remove(req.user?.user, form);
    return res.json(RestResult.single({ form, favourite: false }));
  } catch (err) {
    Errors.ReturnError(res, err);
  }
};

export default { find, add, remove };
