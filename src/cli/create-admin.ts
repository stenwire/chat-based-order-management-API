import { PrismaClient } from '@prisma/client';
import { createOrPromoteAdmin } from '../auth/admin-accounts';

// Usage: ADMIN_EMAIL=... [ADMIN_NAME=... ADMIN_PASSWORD=...] create-admin
async function main() {
  const prisma = new PrismaClient();
  try {
    const { user, outcome } = await createOrPromoteAdmin(prisma, {
      email: process.env.ADMIN_EMAIL,
      name: process.env.ADMIN_NAME,
      password: process.env.ADMIN_PASSWORD,
    });
    const messages = {
      created: `Created admin ${user.email} (${user.id})`,
      promoted: `Promoted ${user.email} to admin; they must sign in again to get an admin token`,
      unchanged: `${user.email} is already an admin; nothing changed`,
    };
    console.log(messages[outcome]);
  } catch (error) {
    console.error(`create-admin failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
