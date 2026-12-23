// The Status page's checks as the Summary says them (lib/healthChecks.js)
import { describe, it, expect } from 'vitest';
import { checkLabel, checkValue, checksToSay } from '@/lib/healthChecks';

const check = (key, status) => ({ key, status, value: 'x' });
const read = { disk: {}, repositories: {}, runners: {} };
const keys = (said) => [said.errors.map((c) => c.key), said.warnings.map((c) => c.key)];

describe('the checks the Summary says', () => {
  it('are those that are not fine, the problems and the warnings apart', () => {
    const checks = [check('ldap', 'error'), check('secrets', 'warning'), check('schema', 'ok')];
    expect(keys(checksToSay(checks, read))).toEqual([['ldap'], ['secrets']]);
    expect(keys(checksToSay(null, read))).toEqual([[], []]);
  });

  it('leave out what the Summary says itself, unless it could not read it', () => {
    const checks = ['disk', 'repositories', 'runners'].map((key) => check(key, 'error'));
    expect(keys(checksToSay(checks, read))).toEqual([[], []]);
    expect(keys(checksToSay(checks, { disk: null, repositories: null, runners: null }))[0]).toHaveLength(3);
    // no runner at all, or none by default : Status alone says it
    expect(keys(checksToSay([check('runners', 'warning')], read))).toEqual([[], ['runners']]);
  });

  it('have the name and the value of the Status page', () => {
    expect(checkLabel((key) => key, 'lastBackup')).toBe('health.checkLastBackup');
    expect(checkValue('2026-12-22T01:26:17.000Z')).toMatch(/^2026-12-2\d \d/);
    expect(checkValue('6 of 6')).toBe('6 of 6');
  });
});
