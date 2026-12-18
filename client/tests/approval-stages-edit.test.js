// The Designer's edits of an approval's stages (lib/approvalStagesEdit.js) and the job page's
// chain of stages (lib/approvalProgress.js) : one stage written at the approval's top as before,
// two or more under stages ; a job of several stages shows each where it stands.
import { describe, test, expect } from 'vitest';
import {
  stageCards,
  setStageKey,
  addStage,
  removeStage,
  moveStage,
  namesNoApprovers,
  isStaged,
} from '@/lib/approvalStagesEdit';
import { approvalProgress, approvalStages } from '@/lib/approvalProgress';

/**
 * Applies the keys an edit sets to an approval, as the Visual tab does to its YAML.
 *
 * Args:
 *   approval (object): the approval.
 *   ops (Array<[string, any]>): the keys and their values (undefined : removed).
 *
 * Returns:
 *   object: the approval after the edit.
 */
function apply(approval, ops) {
  const out = { ...approval };
  for (const [k, v] of ops) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

describe('the Designer : one stage, then several', () => {
  const one = { message: 'Go?', roles: ['ops'], required: 2, timeout: 60 };

  test('one stage is the approval itself', () => {
    expect(isStaged(one)).toBe(false);
    expect(stageCards(one)).toEqual([{ roles: ['ops'], required: 2, timeout: 60 }]);
  });

  test('an edit of one stage sets the key at its top ; roles stay a list', () => {
    expect(setStageKey(one, 0, 'groups', ['ldap/DBA Team'])).toEqual([['groups', ['ldap/DBA Team']]]);
    expect(setStageKey(one, 0, 'roles', [])).toEqual([['roles', []]]);
    expect(setStageKey(one, 0, 'required', undefined)).toEqual([['required', undefined]]);
  });

  test('adding a stage moves the top into stage 1 ; removing back to one moves it back', () => {
    const two = apply(one, addStage(one));
    expect(two).toEqual({ message: 'Go?', stages: [{ roles: ['ops'], required: 2, timeout: 60 }, {}] });
    const edited = apply(two, setStageKey(two, 1, 'users', ['local/bob']));
    expect(edited.stages[1]).toEqual({ users: ['local/bob'] });
    expect(apply(edited, removeStage(edited, 0))).toEqual({ message: 'Go?', roles: [], users: ['local/bob'] });
  });

  test('moving a stage, never past either end', () => {
    const two = {
      message: 'x',
      stages: [
        { title: 'A', roles: ['a'] },
        { title: 'B', roles: ['b'] },
      ],
    };
    expect(apply(two, moveStage(two, 0, 1)).stages.map((s) => s.title)).toEqual(['B', 'A']);
    expect(moveStage(two, 0, -1)).toEqual([]);
    expect(removeStage({ message: 'x', roles: [] }, 0)).toEqual([]);
  });

  test('defaults are not written ; a stage naming nobody is told', () => {
    const two = { message: 'x', stages: [{ roles: ['a'] }, { roles: ['b'] }] };
    const ops = setStageKey(two, 0, 'onTimeout', 'reject');
    expect(ops[0][1][0]).toEqual({ roles: ['a'] });
    expect(namesNoApprovers({ title: 'x' })).toBe(true);
    expect(namesNoApprovers({ groups: ['local/g'] })).toBe(false);
  });
});

describe('the job page : the chain of stages', () => {
  const approval = {
    title: 'DB',
    roles: [],
    stages: [
      { title: 'Lead', roles: ['team-leads'] },
      { title: 'DBAs', groups: ['ldap/DBA Team'], required: 2 },
    ],
    current: { index: 1, title: 'DBAs', groups: ['ldap/DBA Team'], required: 2, round: 'r2' },
    passed: [{ index: 0, round: 'r1', how: 'approved' }],
  };
  const votes = [
    { round: 'r1', user: 'anna', user_type: 'ldap', vote: 'approve' },
    { round: 'r2', user: 'peter', user_type: 'ldap', vote: 'approve' },
  ];

  test('the running stage decides the progress', () => {
    expect(approvalProgress({ approval, votes }, null)).toMatchObject({ approvals: 1, required: 2 });
  });

  test('each stage where it stands', () => {
    expect(approvalStages({ status: 'approve', approval: JSON.stringify(approval), votes })).toEqual([
      { index: 0, title: 'Lead', approvers: 'team-leads', state: 'passed' },
      { index: 1, title: 'DBAs', approvers: 'ldap/DBA Team', state: 'waiting', approvals: 1, required: 2 },
    ]);
    expect(approvalStages({ status: 'rejected', approval, votes }).map((s) => s.state)).toEqual(['passed', 'rejected']);
  });

  test('none for an approval of one stage', () => {
    expect(approvalStages({ status: 'approve', approval: { roles: ['ops'], round: 'r' } })).toEqual([]);
  });
});
