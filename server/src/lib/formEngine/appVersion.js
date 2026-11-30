/******************************************************************/
/*                                                                */
/*  A form for some versions of AnsibleForms (appVersion) : a     */
/*  version range, as npm writes them (>=7.9, <8, 7.9.x, 7.9.2,   */
/*  >=7.5 <7.9, 7.8.x || >=7.10). The same form name may be       */
/*  defined more than once, each copy for other versions :        */
/*                                                                */
/*  - a copy whose range leaves the running version out is not    */
/*    loaded (another version's) ;                                */
/*  - of the copies left, one with a range wins over one without  */
/*    (the copy without is the one the versions before appVersion */
/*    load : they reject a form carrying it, so it must come      */
/*    first) ;                                                    */
/*  - two copies left of the same kind : the first read is used,  */
/*    the other is a duplicate, as before.                        */
/*                                                                */
/*  A release candidate counts as its release (7.9.0-rc.12 is     */
/*  7.9.0) ; a version that is not one (a dev build without any)  */
/*  takes every range. Shared by the server (Form.load, the save) */
/*  and the Designer (its warnings) : browser-safe.               */
/*                                                                */
/******************************************************************/

import semver from 'semver';

// what a copy is, against the running version (copyStatuses)
export const USED = 'used';
export const DUPLICATE = 'duplicate';
export const OTHER_VERSION = 'otherVersion';
export const REPLACED = 'replaced';
export const INVALID = 'invalid';

/**
 * Whether a form gives a version range at all.
 *
 * Args:
 *   form (object): the form.
 *
 * Returns:
 *   boolean: true when it has an appVersion.
 */
export function hasRange(form) {
  return !!form && typeof form === 'object' && form.appVersion !== undefined && form.appVersion !== null;
}

/**
 * Whether a range is one.
 *
 * Args:
 *   range (any): the appVersion.
 *
 * Returns:
 *   boolean: true when it is a version range.
 */
export function isValidRange(range) {
  return typeof range === 'string' && range.trim() !== '' && semver.validRange(range) !== null;
}

/**
 * A version as ranges are tested against : its x.y.z, a pre-release's dropped (a release
 * candidate counts as its release) ; null when it is not one.
 *
 * Args:
 *   version (string): the running version (7.9.0, 7.9.0-rc.12.3).
 *
 * Returns:
 *   string|null: the x.y.z.
 */
export function releaseOf(version) {
  if (typeof version !== 'string') return null;
  const parsed = semver.coerce(version);
  return parsed ? parsed.version : null;
}

/**
 * Whether a form is for a version : no range is for every version, a range that is not one for
 * none, and a version that is not one takes every range.
 *
 * Args:
 *   form (object): the form.
 *   version (string): the running version.
 *
 * Returns:
 *   boolean: true when it is.
 */
export function isForVersion(form, version) {
  if (!hasRange(form)) return true;
  if (!isValidRange(form.appVersion)) return false;
  const release = releaseOf(version);
  if (!release) return true;
  return semver.satisfies(release, form.appVersion);
}

/**
 * Whether two copies of a name could both be loaded by one version : both without a range, or
 * both with ranges sharing a version. A copy with a range and one without never clash (the
 * first wins). A range that is not one clashes only with the very same text.
 *
 * Args:
 *   a (object): a form.
 *   b (object): another, of the same name.
 *
 * Returns:
 *   boolean: true when they clash.
 */
export function copiesClash(a, b) {
  const ra = hasRange(a);
  const rb = hasRange(b);
  if (!ra && !rb) return true;
  if (ra !== rb) return false;
  if (!isValidRange(a.appVersion) || !isValidRange(b.appVersion)) return a.appVersion === b.appVersion;
  try {
    return semver.intersects(a.appVersion, b.appVersion);
  } catch {
    return a.appVersion === b.appVersion;
  }
}

/**
 * A form's key where its copies are told apart : its name, and its range when it has one.
 *
 * Args:
 *   form (object): the form.
 *
 * Returns:
 *   string|undefined: the key ; undefined without a name.
 */
export function copyKey(form) {
  if (!form?.name) return undefined;
  return hasRange(form) ? `${form.name}\u0000${form.appVersion}` : form.name;
}

/**
 * What each form is, against the running version, its copies of a name taken in the order read :
 * used (the one its name resolves to), duplicate (a later copy clashing with it), otherVersion
 * (its range leaves the version out), replaced (no range, a copy with one is used) or invalid (its
 * range is not one). A form without a name is left undefined.
 *
 * Args:
 *   forms (object[]): the forms, in the order read.
 *   version (string): the running version.
 *
 * Returns:
 *   string[]: per form, by its index.
 */
export function copyStatuses(forms, version) {
  const list = Array.isArray(forms) ? forms : [];
  const status = new Array(list.length);
  const byName = new Map();
  list.forEach((form, i) => {
    if (!form?.name) return;
    if (!byName.has(form.name)) byName.set(form.name, []);
    byName.get(form.name).push(i);
  });
  for (const indexes of byName.values()) {
    const candidates = [];
    for (const i of indexes) {
      const form = list[i];
      if (hasRange(form) && !isValidRange(form.appVersion)) status[i] = INVALID;
      else if (!isForVersion(form, version)) status[i] = OTHER_VERSION;
      else candidates.push(i);
    }
    const ranged = candidates.filter((i) => hasRange(list[i]));
    const pool = ranged.length ? ranged : candidates;
    if (ranged.length) for (const i of candidates) if (!hasRange(list[i])) status[i] = REPLACED;
    pool.forEach((i, n) => (status[i] = n === 0 ? USED : DUPLICATE));
  }
  return status;
}

/**
 * The copies that clash with a copy of the same name before them (copiesClash) : what a save
 * refuses and the Designer warns of, whatever the running version.
 *
 * Args:
 *   forms (object[]): the forms, in their order.
 *
 * Returns:
 *   number[]: the indexes of the clashing copies (the later ones).
 */
export function clashingCopies(forms) {
  const list = Array.isArray(forms) ? forms : [];
  const out = [];
  list.forEach((form, i) => {
    if (!form?.name) return;
    for (let j = 0; j < i; j++) {
      if (list[j]?.name === form.name && copiesClash(list[j], form)) {
        out.push(i);
        return;
      }
    }
  });
  return out;
}

export default {
  USED,
  DUPLICATE,
  OTHER_VERSION,
  REPLACED,
  INVALID,
  hasRange,
  isValidRange,
  releaseOf,
  isForVersion,
  copiesClash,
  copyKey,
  copyStatuses,
  clashingCopies,
};
