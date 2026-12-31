/******************************************************************/
/*                                                                */
/*  The values of a custom credential, by the fields of its type  */
/*  (lib/credentialTypeDefs.js) : two maps, the plain ones        */
/*  (inputs) and the secret ones (secret_inputs, encrypted), each */
/*  stored as JSON text. Read, compared and shown here ; checked  */
/*  against their type by models/credential.model.v2.js.          */
/*                                                                */
/******************************************************************/
import Errors from "./errors.js";
import { SECRET_MASK } from "./secretMask.js";

/**
 * A map of a custom credential's values, as a caller sends it (a map, or its JSON text) or as the
 * database has it (JSON text).
 *
 * Args:
 *   value (any): the map.
 *
 * Returns:
 *   object: the map ; {} for none.
 *
 * Raises:
 *   BadRequestError: it is no map.
 */
export function inputMap(value) {
  if (value === undefined || value === null || value === '') return {};
  let map = value;
  if (typeof value === 'string') {
    try {
      map = JSON.parse(value);
    } catch {
      map = null;
    }
  }
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Errors.BadRequestError("A custom credential's inputs are a map of its type's fields");
  return map;
}

/**
 * A map of values as it is stored.
 *
 * Args:
 *   map (object): the map.
 *
 * Returns:
 *   string|null: its JSON text ; null for an empty one.
 */
export function inputText(map) {
  return Object.keys(map).length ? JSON.stringify(map) : null;
}

/**
 * A credential's two maps of values read, and its plain numbers as the texts they are stored as :
 * what a file or the config seed declares, and what the database has, alike.
 *
 * Args:
 *   record (object): the credential.
 *
 * Returns:
 *   object: a copy, its inputs and secret_inputs maps (left out when it has none).
 */
export function withInputMaps(record) {
  const out = { ...record };
  for (const f of ['inputs', 'secret_inputs']) {
    if (out[f] === undefined) continue;
    const map = Object.entries(inputMap(out[f])).map(([k, v]) => [k, typeof v === 'number' ? String(v) : v]);
    if (map.length) out[f] = Object.fromEntries(map);
    else delete out[f];
  }
  return out;
}

/**
 * A credential the config seed declares, as it is compared with the stored one : its values left
 * out when they are the stored ones, wherever each is (a secret one the seed gives in inputs is
 * stored with the secrets).
 *
 * Args:
 *   data (object): the credential as declared.
 *   row (object): the stored one, decrypted.
 *
 * Returns:
 *   object: what to compare.
 */
export function comparedInputs(data, row) {
  if (data.inputs === undefined && data.secret_inputs === undefined) return data;
  const [now, was] = [withInputMaps(data), withInputMaps(row)];
  const declared = { ...now.inputs, ...now.secret_inputs };
  const stored = { ...was.inputs, ...was.secret_inputs };
  const gone = (f) => data[f] !== undefined && Object.keys(was[f] || {}).some((k) => !(k in declared));
  const equal = Object.keys(declared).every((k) => String(stored[k]) === String(declared[k]));
  if (!equal || gone('inputs') || gone('secret_inputs')) return now;
  delete now.inputs;
  delete now.secret_inputs;
  return now;
}

/**
 * A custom credential's values as the API shows them : its plain ones, and its secret ones masked,
 * those of a field its type made secret after they were stored among them.
 *
 * Args:
 *   record (object): the credential, decrypted.
 *   fields (Map<string, string[]>): the fields each type keeps secret (lib/credentialTypes.js
 *     secretFields).
 *
 * Returns:
 *   object: a copy, its inputs and secret_inputs maps ; the record itself for another type.
 */
export function showInputs(record, fields = new Map()) {
  if (!record || record.credential_type !== 'custom') return record;
  const inputs = inputMap(record.inputs);
  const now = (fields.get(record.custom_type) || []).filter((id) => id in inputs);
  now.forEach((id) => delete inputs[id]);
  const secrets = [...new Set([...Object.keys(inputMap(record.secret_inputs)), ...now])];
  return { ...record, inputs, secret_inputs: Object.fromEntries(secrets.map((k) => [k, SECRET_MASK])) };
}

export default { inputMap, inputText, withInputMaps, comparedInputs, showInputs };
