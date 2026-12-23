// allowApiTokens, left out, is given by the server to admins by default (and to a role whose
// extendedTokenExpiration grants tokens). The role editor must show that effective value, or a
// save writes the shown false into every admin role and its users lose API tokens.
import { describe, it, expect } from 'vitest';
import { roleToEditable, serializeRole } from '@/config/roles';

describe('allowApiTokens defaults to the server value', () => {
  it('an admin role without the option shows it on', () => {
    expect(roleToEditable({ name: 'admin' }).options.allowApiTokens).toBe(true);
    expect(roleToEditable({ name: 'platformAdmins', options: { admin: true } }).options.allowApiTokens).toBe(true);
  });

  it('saving an untouched admin role leaves it as it was', () => {
    const admin = { name: 'admin', groups: ['local/admins'] };
    expect(serializeRole(roleToEditable(admin))).toEqual(admin);
    const optionAdmin = { name: 'platformAdmins', groups: ['local/x'], options: { admin: true } };
    expect(serializeRole(roleToEditable(optionAdmin))).toEqual(optionAdmin);
  });

  it('a non-admin role with extendedTokenExpiration still gets API tokens', () => {
    expect(roleToEditable({ name: 'ops', options: { extendedTokenExpiration: true } }).options.allowApiTokens).toBe(
      true,
    );
  });

  it('an admin role that explicitly turned API tokens off keeps them off', () => {
    const role = roleToEditable({ name: 'admin', options: { allowApiTokens: false } });
    expect(role.options.allowApiTokens).toBe(false);
    expect(serializeRole(role).options).toEqual({ allowApiTokens: false });
  });
});
