import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createOrPromoteAdmin } from './admin-accounts';

describe('createOrPromoteAdmin', () => {
  const prisma = {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    },
  };
  const input = {
    email: 'boss@example.com',
    name: 'Boss',
    password: 'password123',
  };

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.user.create.mockImplementation(async ({ data }) => ({
      id: 'new',
      ...data,
    }));
    prisma.user.update.mockImplementation(async ({ data }) => ({
      id: 'existing',
      email: input.email,
      ...data,
    }));
  });

  it('creates an admin with a hashed password', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    const result = await createOrPromoteAdmin(prisma as any, input);

    expect(result.outcome).toBe('created');
    const { data } = prisma.user.create.mock.calls[0][0];
    expect(data).toMatchObject({
      email: 'boss@example.com',
      name: 'Boss',
      role: UserRole.ADMIN,
    });
    expect(await bcrypt.compare('password123', data.password)).toBe(true);
  });

  it('promotes an existing user without touching their password', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'existing',
      email: input.email,
      role: UserRole.USER,
    });

    const result = await createOrPromoteAdmin(prisma as any, {
      email: input.email,
    });

    expect(result.outcome).toBe('promoted');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'existing' },
      data: { role: UserRole.ADMIN },
    });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('leaves an existing admin unchanged', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'existing',
      email: input.email,
      role: UserRole.ADMIN,
    });

    const result = await createOrPromoteAdmin(prisma as any, input);

    expect(result.outcome).toBe('unchanged');
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it.each([
    ['no email', { ...input, email: ' ' }, 'An email is required'],
    ['no name', { ...input, name: undefined }, 'A name is required'],
    ['a short password', { ...input, password: 'short' }, 'at least 8'],
  ])('refuses to create an admin with %s', async (_, bad, message) => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(createOrPromoteAdmin(prisma as any, bad)).rejects.toThrow(
      message,
    );
    expect(prisma.user.create).not.toHaveBeenCalled();
  });
});
