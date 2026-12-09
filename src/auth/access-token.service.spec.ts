import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { AccessTokenService } from './access-token.service';

describe('AccessTokenService', () => {
  const secret = 'test-access-secret';
  const jwt = new JwtService();
  const config = { get: () => secret } as unknown as ConfigService;
  const service = new AccessTokenService(jwt, config);
  const payload = {
    sub: 'user-1',
    email: 'u@example.com',
    role: UserRole.USER,
  };

  it('maps a valid token to the same user shape as the REST guard', async () => {
    const token = jwt.sign(payload, { secret, expiresIn: '1m' });

    await expect(service.verify(token)).resolves.toEqual({
      id: 'user-1',
      email: 'u@example.com',
      role: UserRole.USER,
    });
  });

  it('rejects a token signed with another secret', async () => {
    const token = jwt.sign(payload, { secret: 'other', expiresIn: '1m' });

    await expect(service.verify(token)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects an expired token', async () => {
    const token = jwt.sign(
      { ...payload, exp: Math.floor(Date.now() / 1000) - 10 },
      { secret },
    );

    await expect(service.verify(token)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a token without a subject', async () => {
    const token = jwt.sign({ email: 'u@example.com' }, { secret });

    await expect(service.verify(token)).rejects.toThrow(UnauthorizedException);
  });
});
