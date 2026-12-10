import { ChatRoomStatus, Prisma, UserRole } from '@prisma/client';

export interface AdminLoad {
  id: string;
  openRooms: number;
}

// Fewest open rooms wins; ties go to the smallest ID so the choice is
// deterministic. Returns null when there are no admins.
export function pickLeastLoadedAdmin(admins: AdminLoad[]): string | null {
  const [first] = [...admins].sort(
    (a, b) => a.openRooms - b.openRooms || a.id.localeCompare(b.id),
  );
  return first?.id ?? null;
}

export async function findLeastLoadedAdmin(
  tx: Prisma.TransactionClient,
): Promise<string | null> {
  const admins = await tx.user.findMany({
    where: { role: UserRole.ADMIN },
    select: {
      id: true,
      _count: {
        select: { chatRooms: { where: { status: ChatRoomStatus.OPEN } } },
      },
    },
  });

  return pickLeastLoadedAdmin(
    admins.map(({ id, _count }) => ({ id, openRooms: _count.chatRooms })),
  );
}
