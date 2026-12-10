import { ConflictException, NotFoundException } from '@nestjs/common';
import { ChatRoomStatus, OrderStatus } from '@prisma/client';
import {
  applyTransition,
  findTransition,
  isLegalTransition,
} from './order-state';

const { REVIEW, PROCESSING, COMPLETED } = OrderStatus;

describe('order state machine', () => {
  describe('isLegalTransition', () => {
    const legal = new Set([
      `${REVIEW}->${PROCESSING}`,
      `${PROCESSING}->${COMPLETED}`,
    ]);
    const pairs = Object.values(OrderStatus).flatMap((from) =>
      Object.values(OrderStatus).map((to) => [from, to] as const),
    );

    it.each(pairs)('%s -> %s', (from, to) => {
      expect(isLegalTransition(from, to)).toBe(legal.has(`${from}->${to}`));
    });
  });

  describe('findTransition', () => {
    it('only lets the chat close move an order to PROCESSING', () => {
      expect(findTransition(PROCESSING, 'CHAT_CLOSED')).toMatchObject({
        from: REVIEW,
      });
      expect(findTransition(PROCESSING, 'ADMIN')).toBeUndefined();
    });

    it('only lets an admin move an order to COMPLETED', () => {
      expect(findTransition(COMPLETED, 'ADMIN')).toMatchObject({
        from: PROCESSING,
      });
      expect(findTransition(COMPLETED, 'CHAT_CLOSED')).toBeUndefined();
    });

    it('never moves an order back to REVIEW', () => {
      expect(findTransition(REVIEW, 'ADMIN')).toBeUndefined();
      expect(findTransition(REVIEW, 'CHAT_CLOSED')).toBeUndefined();
    });
  });

  describe('applyTransition', () => {
    const complete = findTransition(COMPLETED, 'ADMIN')!;
    const tx = {
      order: {
        updateMany: jest.fn(),
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
      },
      orderStatusHistory: { create: jest.fn() },
    };

    beforeEach(() => jest.resetAllMocks());

    it('writes conditionally on the from-status and the guard', async () => {
      tx.order.updateMany.mockResolvedValueOnce({ count: 1 });
      tx.order.findUniqueOrThrow.mockResolvedValueOnce({ status: COMPLETED });

      await expect(
        applyTransition(tx as any, 'order-1', complete, 'admin-1'),
      ).resolves.toEqual({ status: COMPLETED });
      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'order-1',
          status: PROCESSING,
          chatRoom: { is: { status: ChatRoomStatus.CLOSED } },
        },
        data: { status: COMPLETED },
      });
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-1',
          from: PROCESSING,
          to: COMPLETED,
          actorId: 'admin-1',
        },
      });
    });

    it('returns 409 with the current status when the order moved on', async () => {
      tx.order.updateMany.mockResolvedValueOnce({ count: 0 });
      tx.order.findUnique.mockResolvedValueOnce({ status: COMPLETED });

      const error = await applyTransition(
        tx as any,
        'order-1',
        complete,
        'admin-1',
      ).catch((e) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
      expect(error.getResponse()).toMatchObject({
        currentStatus: COMPLETED,
        message: `Cannot move order from ${COMPLETED} to ${COMPLETED}: it must be ${PROCESSING}`,
      });
    });

    it('explains a failed guard when the status itself matched', async () => {
      tx.order.updateMany.mockResolvedValueOnce({ count: 0 });
      tx.order.findUnique.mockResolvedValueOnce({ status: PROCESSING });

      const error = await applyTransition(
        tx as any,
        'order-1',
        complete,
        'admin-1',
      ).catch((e) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse().message).toContain('chat must be CLOSED');
    });

    it('returns 404 when the order does not exist', async () => {
      tx.order.updateMany.mockResolvedValueOnce({ count: 0 });
      tx.order.findUnique.mockResolvedValueOnce(null);

      await expect(
        applyTransition(tx as any, 'missing', complete, 'admin-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
