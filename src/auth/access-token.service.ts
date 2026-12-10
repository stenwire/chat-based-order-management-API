import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthUser, JwtPayload, toAuthUser } from './jwt-payload';

export interface VerifiedAccessToken {
  user: AuthUser;
  // Epoch milliseconds; null when the token has no `exp` claim.
  expiresAt: number | null;
}

// Verifies access tokens outside the HTTP guard (e.g. the WebSocket handshake)
// with the same secret, expiry check and payload mapping as JwtStrategy.
@Injectable()
export class AccessTokenService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async verify(token: string): Promise<VerifiedAccessToken> {
    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
        secret: this.configService.get<string>('JWT_ACCESS_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    if (typeof payload?.sub !== 'string') {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    return {
      user: toAuthUser(payload),
      expiresAt: typeof payload.exp === 'number' ? payload.exp * 1000 : null,
    };
  }
}
