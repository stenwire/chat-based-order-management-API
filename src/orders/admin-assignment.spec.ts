import { ChatRoomStatus, UserRole } from '@prisma/client';
import { findLeastLoadedAdmin, pickLeastLoadedAdmin } from './admin-assignment';

describe('admin assignment', () => {
  describe('pickLeastLoadedAdmin', () => {
    it('picks the admin with the fewest open rooms', () => {
      expect(
        pickLeastLoadedAdmin([
          { id: 'a', openRooms: 3 },
          { id: 'b', openRooms: 1 },
          { id: 'c', openRooms: 2 },
        ]),
      ).toBe('b');
    });

    it('breaks ties by the smallest ID, whatever the input order', () => {
      const admins = [
        { id: 'c', openRooms: 1 },
        { id: 'a', openRooms: 1 },
        { id: 'b', openRooms: 1 },
      ];
      expect(pickLeastLoadedAdmin(admins)).toBe('a');
      expect(pickLeastLoadedAdmin([...admins].reverse())).toBe('a');
    });

    it('returns null when there are no admins', () => {
      expect(pickLeastLoadedAdmin([])).toBeNull();
    });
  });

  describe('findLeastLoadedAdmin', () => {
    it('counts only OPEN rooms per admin', async () => {
      const tx = {
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'a', _count: { chatRooms: 2 } },
            { id: 'b', _count: { chatRooms: 0 } },
          ]),
        },
      };

      await expect(findLeastLoadedAdmin(tx as any)).resolves.toBe('b');
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { role: UserRole.ADMIN },
        select: {
          id: true,
          _count: {
            select: { chatRooms: { where: { status: ChatRoomStatus.OPEN } } },
          },
        },
      });
    });
  });
});
