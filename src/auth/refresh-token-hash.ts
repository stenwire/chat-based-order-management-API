import { createHash, timingSafeEqual } from 'crypto';

// Not bcrypt: it compares only the first 72 bytes, which every refresh
// token of a user shares, so any old token matched the newest hash.
// The tokens are signed and unguessable, so a fast hash is enough.
export const hashRefreshToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export function refreshTokenMatches(token: string, storedHash: string) {
  const actual = Buffer.from(hashRefreshToken(token));
  const expected = Buffer.from(storedHash);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
