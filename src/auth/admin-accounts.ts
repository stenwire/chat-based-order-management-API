import { PrismaClient, User, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { MIN_PASSWORD_LENGTH } from './dto/auth.dto';

export interface AdminInput {
  email?: string;
  name?: string;
  password?: string;
}

export type AdminResult = {
  user: Pick<User, 'id' | 'email' | 'role'>;
  outcome: 'created' | 'promoted' | 'unchanged';
};

// Admins can't sign up through the API; this is the only way to make one.
// An existing user is promoted and keeps their password.
export async function createOrPromoteAdmin(
  prisma: Pick<PrismaClient, 'user'>,
  { email, name, password }: AdminInput,
): Promise<AdminResult> {
  if (!email?.trim()) {
    throw new Error('An email is required');
  }
  email = email.trim();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing?.role === UserRole.ADMIN) {
    return { user: existing, outcome: 'unchanged' };
  }
  if (existing) {
    const user = await prisma.user.update({
      where: { id: existing.id },
      data: { role: UserRole.ADMIN },
    });
    return { user, outcome: 'promoted' };
  }

  if (!name?.trim()) {
    throw new Error('A name is required to create a new admin');
  }
  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `A password of at least ${MIN_PASSWORD_LENGTH} characters is required to create a new admin`,
    );
  }

  const user = await prisma.user.create({
    data: {
      email,
      name: name.trim(),
      password: await bcrypt.hash(password, 10),
      role: UserRole.ADMIN,
    },
  });
  return { user, outcome: 'created' };
}
