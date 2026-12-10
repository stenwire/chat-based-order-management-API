import { hashRefreshToken, refreshTokenMatches } from './refresh-token-hash';

describe('refresh token hashing', () => {
  const prefix = 'x'.repeat(100);

  it('matches the token it was made from', () => {
    expect(refreshTokenMatches('token', hashRefreshToken('token'))).toBe(true);
  });

  it('tells apart tokens that share a long prefix', () => {
    const stored = hashRefreshToken(`${prefix}-new`);

    expect(refreshTokenMatches(`${prefix}-old`, stored)).toBe(false);
  });

  it('rejects a hash in another format, such as a legacy bcrypt hash', () => {
    const bcryptHash =
      '$2b$10$abcdefghijklmnopqrstuuF1dQ0wDj1rE6m3lY0G0p7a8Zz2y5Y2Ge';

    expect(refreshTokenMatches('token', bcryptHash)).toBe(false);
  });
});
