import { UserRole } from '@prisma/client';

export interface JwtPayload {
  sub: string;
  email: string;
  role: UserRole;
  exp?: number;
}

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
}

export const toAuthUser = (payload: JwtPayload): AuthUser => ({
  id: payload.sub,
  email: payload.email,
  role: payload.role,
});
