'use strict';
/******************************************************************/
/*                                                                */
/*  Favourite forms : the forms a user starred on the forms       */
/*  page, one row per user and form name (favourite_forms).       */
/*                                                                */
/*  A favourite is kept by the form's name only. A form renamed   */
/*  or deleted is simply no longer listed : the controller        */
/*  returns only the names of the forms the user sees now.        */
/*                                                                */
/******************************************************************/
import mysql from './db.model.js';
import Errors from '../lib/errors.js';

// ─── limits ──────────────────────────────────────────────────────────────────

// the longest form name kept (the column's size)
export const MAX_FORM = 250;

// ─── helpers ─────────────────────────────────────────────────────────────────

/**
 * The signed-in user a favourite belongs to : its username and its type, as the token says.
 *
 * Args:
 *   user (object): the signed-in user (req.user.user), its username and type.
 *
 * Returns:
 *   object: { user, user_type }.
 *
 * Raises:
 *   AccessDeniedError: no user is signed in.
 */
function ownerOf(user) {
  const name = String(user?.username || '');
  if (!name) throw new Errors.AccessDeniedError('No signed-in user');
  return { user: name, user_type: String(user?.type || 'local') };
}

/**
 * A form name as it is stored : a non-empty string no longer than the column.
 *
 * Args:
 *   form (string): the form's name.
 *
 * Returns:
 *   string: the name.
 *
 * Raises:
 *   BadRequestError: no name, or one longer than the column.
 */
function formOf(form) {
  const name = typeof form === 'string' ? form : '';
  if (!name.trim()) throw new Errors.BadRequestError('Missing required field: form');
  if (name.length > MAX_FORM) throw new Errors.BadRequestError(`A form name is at most ${MAX_FORM} characters`);
  return name;
}

// ─── the model ───────────────────────────────────────────────────────────────

const FavouriteForm = {
  /**
   * The names of the forms a user starred, in the order they were starred. A name may be of a
   * form that was renamed or deleted since : the caller keeps only the forms the user sees.
   *
   * Args:
   *   user (object): the signed-in user, its username and type.
   *
   * Returns:
   *   Promise<string[]>: the form names.
   *
   * Raises:
   *   AccessDeniedError: no user is signed in.
   */
  async forUser(user) {
    const owner = ownerOf(user);
    const rows = await mysql.do(
      'SELECT form FROM AnsibleForms.`favourite_forms` WHERE `user` = ? AND user_type = ? ORDER BY created_at, id',
      [owner.user, owner.user_type],
    );
    return (rows || []).map((r) => r.form);
  },

  /**
   * Stars a form for a user. Starring it again changes nothing (the unique key on user, type
   * and form).
   *
   * Args:
   *   user (object): the signed-in user, its username and type.
   *   form (string): the form's name ; the caller checked the user sees it.
   *
   * Raises:
   *   AccessDeniedError: no user is signed in.
   *   BadRequestError: no form name, or one too long.
   */
  async add(user, form) {
    const owner = ownerOf(user);
    await mysql.do('INSERT IGNORE INTO AnsibleForms.`favourite_forms` SET ?', {
      ...owner,
      form: formOf(form),
    });
  },

  /**
   * Unstars a form for a user. A form that was not starred changes nothing.
   *
   * Args:
   *   user (object): the signed-in user, its username and type.
   *   form (string): the form's name.
   *
   * Raises:
   *   AccessDeniedError: no user is signed in.
   *   BadRequestError: no form name, or one too long.
   */
  async remove(user, form) {
    const owner = ownerOf(user);
    await mysql.do('DELETE FROM AnsibleForms.`favourite_forms` WHERE `user` = ? AND user_type = ? AND form = ?', [
      owner.user,
      owner.user_type,
      formOf(form),
    ]);
  },
};

export default FavouriteForm;
