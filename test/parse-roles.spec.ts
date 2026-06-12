import { parseRolesHeader, isAdmin } from '../src/authz/identity';

describe('parseRolesHeader', () => {
  it('parses JSON array', () => {
    expect(parseRolesHeader('["ROLE_ADMIN","ROLE_USER"]')).toEqual(['ROLE_ADMIN', 'ROLE_USER']);
  });

  it('parses Go fmt.Sprint format', () => {
    expect(parseRolesHeader('[ROLE_ADMIN ROLE_USER]')).toEqual(['ROLE_ADMIN', 'ROLE_USER']);
  });

  it('parses comma-separated', () => {
    expect(parseRolesHeader('ROLE_ADMIN,ROLE_USER')).toEqual(['ROLE_ADMIN', 'ROLE_USER']);
  });

  it('strips oauth2-proxy role: prefix from Keycloak realm roles', () => {
    expect(parseRolesHeader('role:ROLE_ADMIN,role:ROLE_USER,role:offline_access')).toEqual([
      'ROLE_ADMIN',
      'ROLE_USER',
    ]);
  });

  it('returns empty array for empty string', () => {
    expect(parseRolesHeader('')).toEqual([]);
  });

  it('filters out non-ROLE_ prefixed values', () => {
    expect(parseRolesHeader('["ROLE_USER","offline_access","default-roles-nexus"]')).toEqual([
      'ROLE_USER',
    ]);
  });
});

describe('isAdmin', () => {
  it('returns true when ROLE_ADMIN present', () => {
    expect(
      isAdmin({ userId: 'u1', email: '', username: '', roles: ['ROLE_ADMIN', 'ROLE_USER'] }),
    ).toBe(true);
  });

  it('returns false when ROLE_ADMIN absent', () => {
    expect(isAdmin({ userId: 'u1', email: '', username: '', roles: ['ROLE_USER'] })).toBe(false);
  });
});
