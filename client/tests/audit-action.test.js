// What an audit entry's row says it was done on (composables/useAuditAction.js) : its name after
// the action, nothing where it only repeats the row.
import { describe, it, expect, vi } from 'vitest';

const WORDS = {
  'audit.actionLabels.runner_update': 'Runner updated',
  'audit.actionLabels.runner_delete': 'Runner deleted',
  'audit.actionLabels.auth_login': 'Sign-in',
  'audit.outcomeSuccess': 'Success',
  'audit.outcomeFailure': 'Failure',
  'audit.outcomeDenied': 'Denied',
  'audit.system': 'system',
};
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key) => WORDS[key] ?? key, te: (key) => key in WORDS }) }));

import { auditTarget, searchWords, useAuditAction } from '@/composables/useAuditAction';

const on = (action, target, actor = 'admin') => auditTarget({ action, target, actor });

describe('auditTarget', () => {
  it('names what the action was done on', () => {
    expect(on('runner.update', 'rte-dev')).toBe('rte-dev');
    expect(on('directory.users.block.create', 'ldap/pnguyen')).toBe('ldap/pnguyen');
    expect(on('backup.create', '20261229000000')).toBe('20261229000000');
  });

  it('marks an id, and reads a name of an address', () => {
    expect(on('job.delete', '147')).toBe('#147');
    expect(on('job.delete', 147)).toBe('#147');
    expect(on('favourite.update', 'Add%20Linux%20user')).toBe('Add Linux user');
    expect(on('runner.update', '100%')).toBe('100%');
  });

  it('is left out where it repeats the row', () => {
    expect(on('auth.login', 'admin')).toBe('');
    expect(on('lock.create', 'lock')).toBe('');
    expect(on('config.keyfiles.file.update', 'keyfiles/file')).toBe('');
    expect(on('disclaimeracceptance.ask-again.create', 'ask-again')).toBe('');
    expect(on('job.create', null)).toBe('');
    // the user a refused sign-in names is not its actor
    expect(on('auth.login', 'bob', null)).toBe('bob');
  });
});

describe('the search', () => {
  const { searchParams } = useAuditAction();
  const actions = ['runner.update', 'runner.delete', 'auth.login', 'some.raw'];
  const meaningsOf = (text) => JSON.parse(searchParams(text, actions).meanings);

  it('is the words typed, without a colon nor the clock', () => {
    expect(searchWords('Runner updated: rte')).toEqual(['runner', 'updated', 'rte']);
    expect(searchWords('2026-12-27 04:02:37 UTC')).toEqual(['2026-12-27', '04:02:37']);
    expect(searchParams('  UTC ', actions)).toEqual({});
  });

  it('says the actions and the outcomes each word stands for', () => {
    const meanings = meaningsOf('updated denied system');
    expect(meanings.updated).toEqual({ actions: 'runner.update', outcomes: '' });
    expect(meanings.denied).toEqual({ actions: '', outcomes: 'denied' });
    expect(meanings.system.system).toBe(true);
    // one without words of its own, by its stored name
    expect(meaningsOf('raw').raw.actions).toBe('some.raw');
  });

  it('names the shorter list : those that do not have it', () => {
    expect(meaningsOf('e').e).toEqual({
      actionsExcept: 'auth.login',
      outcomes: 'success failure denied',
      system: true,
    });
  });
});
