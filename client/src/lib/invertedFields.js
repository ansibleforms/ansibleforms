/******************************************************************/
/*                                                                */
/*  The switches shown the other way round from what they store   */
/*  (field.inverted) : a registry's Skip TLS check is on when its */
/*  tls_verify is off. The form holds what the switch shows, the  */
/*  api what the record stores ; these two turn one into the      */
/*  other, read and written by AppAdminSingle and AppAdminMulti.  */
/*                                                                */
/******************************************************************/

/**
 * What an inverted switch shows for a stored value : on when the value is off. A value not given
 * (a new record) is taken as on, so the switch starts off.
 *
 * Args:
 *   value (any): the stored value (1, 0, true, false, null).
 *
 * Returns:
 *   boolean: the switch's state.
 */
export function shownValue(value) {
  return !Number(value ?? 1);
}

/**
 * The record as the form shows it : each inverted switch turned round, the record changed in
 * place.
 *
 * Args:
 *   fields (object[]): the fields (those with inverted are turned).
 *   record (object): the record as the api gave it.
 *
 * Returns:
 *   object: the same record.
 */
export function toForm(fields, record) {
  for (const field of fields || []) {
    if (field.inverted && record) record[field.key] = shownValue(record[field.key]);
  }
  return record;
}

/**
 * The body the api is sent : a copy of the form's values, each inverted switch turned back to
 * what is stored (1 or 0).
 *
 * Args:
 *   fields (object[]): the fields (those with inverted are turned).
 *   values (object): the form's values.
 *
 * Returns:
 *   object: a copy, as the api stores it.
 */
export function toApi(fields, values) {
  const body = { ...values };
  for (const field of fields || []) {
    if (field.inverted) body[field.key] = body[field.key] ? 0 : 1;
  }
  return body;
}
