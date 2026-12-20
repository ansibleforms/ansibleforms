// The error of a validIf or validIfNot does not blink while the check it reads is worked out again
// (lib/heldErrors.js).
import { describe, it, expect } from 'vitest';
import { ref } from 'vue';
import { asShown, checksOf, heldErrors, isCheckError } from '@/lib/heldErrors';

const error = (type) => ({ $uid: type, $params: { type } });

describe('the errors shown', () => {
  it('know a check error from the others', () => {
    expect([error('validIf'), error('validIfNot'), error('required'), {}, undefined].map(isCheckError)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });
  it('keep their text, whatever becomes of what it names', () => {
    const live = { ...error('validIf'), $message: ref('busy: node-a') };
    const held = asShown(live);
    live.$message.value = 'busy: $(node)';
    expect(held.$message).toBe('busy: node-a');
    expect(held.$params).toEqual({ type: 'validIf', description: 'busy: node-a' });
    expect(isCheckError(held)).toBe(true);
  });
  it('know the checks a field reads', () => {
    expect(checksOf({ validIf: { field: 'a' }, validIfNot: { field: 'b' } })).toEqual(['a', 'b']);
    expect(checksOf({ required: true })).toEqual([]);
    expect(checksOf(undefined)).toEqual([]);
  });
  it('are the ones of now once the check answered', () => {
    const now = [error('required'), error('validIf')];
    expect(heldErrors(now, [], false)).toBe(now);
    expect(heldErrors([], [error('validIf')], false)).toEqual([]);
  });
  it('stay as they were while the check is worked out again', () => {
    expect(heldErrors([error('validIf')], [], true)).toEqual([]);
    expect(heldErrors([error('validIf')], undefined, true)).toEqual([]);
    expect(heldErrors([], [error('validIfNot')], true)).toEqual([error('validIfNot')]);
  });
  it('keep the other rules live meanwhile', () => {
    expect(heldErrors([error('required'), error('validIf')], [], true)).toEqual([error('required')]);
  });
});
