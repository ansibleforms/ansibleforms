/******************************************************************/
/*                                                                */
/*  The Designer's edits of a form's approval stages              */
/*  (server/src/lib/approvalStages.js) : pure, each edit the keys */
/*  of the approval it sets ([key, value] pairs, undefined        */
/*  removing one), applied to the YAML by the Visual tab.         */
/*                                                                */
/*  One stage is written as before, its approvers, quorum and     */
/*  timeout at the approval's top ; two or more as `stages`, the  */
/*  top's then empty. Adding a stage to one moves its keys into   */
/*  stage 1 ; removing all but one moves them back.               */
/*                                                                */
/******************************************************************/

// what a stage holds, at the approval's top for one stage
export const STAGE_KEYS = ['roles', 'groups', 'users', 'required', 'timeout', 'onTimeout'];
// what names its approvers
export const APPROVER_KINDS = ['roles', 'groups', 'users'];

/**
 * Whether an approval runs through stages : two or more (one is written at its top).
 *
 * Args:
 *   approval (object|null): the approval as the form writes it.
 *
 * Returns:
 *   boolean: true when it has stages.
 */
export function isStaged(approval) {
  return Array.isArray(approval?.stages) && approval.stages.length > 0;
}

/**
 * The stages as the Visual tab shows them : the approval's own for one written at its top.
 *
 * Args:
 *   approval (object|null): the approval as the form writes it.
 *
 * Returns:
 *   object[]: the stages, each a copy ; one for an approval without stages.
 */
export function stageCards(approval) {
  if (isStaged(approval)) return approval.stages.map((s) => ({ ...(s || {}) }));
  const one = {};
  for (const k of STAGE_KEYS) if (approval?.[k] !== undefined) one[k] = approval[k];
  return [one];
}

/**
 * A stage without what it leaves to its default : empty lists, required 1, no timeout, onTimeout
 * reject (the default), an empty title.
 *
 * Args:
 *   stage (object): the stage.
 *
 * Returns:
 *   object: the stage as it is written.
 */
function written(stage) {
  const out = {};
  for (const [k, v] of Object.entries(stage || {})) {
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (k === 'required' && !(Number(v) > 1)) continue;
    if (k === 'timeout' && !(Number(v) > 0)) continue;
    if (k === 'onTimeout' && v !== 'approve') continue;
    out[k] = v;
  }
  return out;
}

/**
 * The keys to set for these stages : `stages` for two or more, the top's own for one.
 *
 * Args:
 *   cards (object[]): the stages.
 *
 * Returns:
 *   Array<[string, any]>: the keys and their values (undefined : removed).
 */
function opsFor(cards) {
  if (cards.length > 1) {
    // the top names no approvers then ; roles [] would say only an admin approves
    return [...STAGE_KEYS.map((k) => [k, undefined]), ['stages', cards.map(written)]];
  }
  const one = written(cards[0] || {});
  // one stage : at the top, roles kept as the schema of before wrote it (a list, maybe empty)
  return [
    ['stages', undefined],
    ['allowSameApprover', undefined],
    ...STAGE_KEYS.map((k) => [k, k === 'roles' ? one.roles || [] : one[k]]),
  ];
}

/**
 * Sets one key of one stage.
 *
 * Args:
 *   approval (object): the approval as the form writes it.
 *   index (number): the stage.
 *   key (string): the key (title, roles, groups, users, required, timeout, onTimeout).
 *   value (any): its value ; undefined, empty or the default removes it.
 *
 * Returns:
 *   Array<[string, any]>: the approval's keys to set.
 */
export function setStageKey(approval, index, key, value) {
  const cards = stageCards(approval);
  if (!cards[index]) return [];
  cards[index] = { ...cards[index], [key]: value };
  if (!isStaged(approval)) {
    const one = written(cards[0]);
    return [[key, key === 'roles' ? one.roles || [] : one[key]]];
  }
  return [['stages', cards.map(written)]];
}

/**
 * Adds a stage at the end : an approval of one gets a second, its own keys moving into stage 1.
 *
 * Args:
 *   approval (object): the approval as the form writes it.
 *
 * Returns:
 *   Array<[string, any]>: the approval's keys to set.
 */
export function addStage(approval) {
  return opsFor([...stageCards(approval), {}]);
}

/**
 * Removes a stage : down to one, its keys move back to the approval's top.
 *
 * Args:
 *   approval (object): the approval as the form writes it.
 *   index (number): the stage.
 *
 * Returns:
 *   Array<[string, any]>: the approval's keys to set ; none when it has one stage only.
 */
export function removeStage(approval, index) {
  const cards = stageCards(approval);
  if (cards.length < 2 || !cards[index]) return [];
  cards.splice(index, 1);
  return opsFor(cards);
}

/**
 * Moves a stage up or down.
 *
 * Args:
 *   approval (object): the approval as the form writes it.
 *   index (number): the stage.
 *   by (number): -1 up, 1 down.
 *
 * Returns:
 *   Array<[string, any]>: the approval's keys to set ; none when it cannot move.
 */
export function moveStage(approval, index, by) {
  const cards = stageCards(approval);
  const to = index + by;
  if (!cards[index] || to < 0 || to >= cards.length) return [];
  [cards[index], cards[to]] = [cards[to], cards[index]];
  return opsFor(cards);
}

/**
 * Whether a stage names no approvers (refused when saved, for an approval of several stages).
 *
 * Args:
 *   stage (object): the stage.
 *
 * Returns:
 *   boolean: true when it names none.
 */
export function namesNoApprovers(stage) {
  return !APPROVER_KINDS.some((k) => Array.isArray(stage?.[k]) && stage[k].length);
}
