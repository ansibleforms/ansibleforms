// The token a builder signs in with (New builder > Add credential) : a credential of type
// AnsibleForms without an address, as a builder dials the controller. A user with Manage builders
// may make that one only (server lib/builderRights.js), so what the dialog sends matters.
import { describe, test, expect } from 'vitest';
import getSettings, { needsServer } from '@/config/settings';

const credentials = getSettings((key) => key).credentials;

describe('a token without an address', () => {
  test('the server is asked of the types that are always dialed, not of a runner token', () => {
    expect(needsServer('rte')).toBe(false);
    for (const type of ['awx', 'aap', 'ascender', 'semaphore', 'rundeck', 'jenkins', 'vault', 'cyberark']) {
      expect(needsServer(type), type).toBe(true);
    }
    expect(needsServer('userpass')).toBe(false);
  });

  test('the dialog sends its name, its type and its token, the rest empty', () => {
    const body = credentials.beforeSave({
      name: 'b1-token',
      credential_type: 'rte',
      password: 'a-long-enough-token',
      secret_source: 'mysql',
      ignore_certs: false,
      port: 3306,
      db_type: 'mysql',
      is_database: false,
    });
    const set = Object.keys(body).filter((k) => body[k]);
    expect(set.sort()).toEqual(['credential_type', 'name', 'password']);
  });
});
