import { ConflictException, NotFoundException } from '@nestjs/common';
import { ChatRoomStatus, Order, OrderStatus, Prisma } from '@prisma/client';

export type TransitionTrigger = 'CHAT_CLOSED' | 'ADMIN';

export interface OrderTransition {
  from: OrderStatus;
  to: OrderStatus;
  trigger: TransitionTrigger;
  // Extra condition checked in the same conditional write as `from`.
  guard?: { where: Prisma.OrderWhereInput; requirement: string };
}

// The only legal moves. Anything not listed here is rejected.
export const ORDER_TRANSITIONS: readonly OrderTransition[] = [
  {
    from: OrderStatus.REVIEW,
    to: OrderStatus.PROCESSING,
    trigger: 'CHAT_CLOSED',
  },
  {
    from: OrderStatus.PROCESSING,
    to: OrderStatus.COMPLETED,
    trigger: 'ADMIN',
    guard: {
      where: { chatRoom: { is: { status: ChatRoomStatus.CLOSED } } },
      requirement: `its chat must be ${ChatRoomStatus.CLOSED} first`,
    },
  },
];

export function findTransition(
  to: OrderStatus,
  trigger: TransitionTrigger,
): OrderTransition | undefined {
  return ORDER_TRANSITIONS.find(
    (transition) => transition.to === to && transition.trigger === trigger,
  );
}

export function isLegalTransition(from: OrderStatus, to: OrderStatus) {
  return ORDER_TRANSITIONS.some(
    (transition) => transition.from === from && transition.to === to,
  );
}

// Check and write in one UPDATE ... WHERE status = from, so two concurrent
// requests cannot both pass; the loser sees count 0 and gets 409. The
// history row shares the caller's transaction.
export async function applyTransition(
  tx: Prisma.TransactionClient,
  orderId: string,
  transition: OrderTransition,
  actorId: string,
): Promise<Order> {
  const { count } = await tx.order.updateMany({
    where: { id: orderId, status: transition.from, ...transition.guard?.where },
    data: { status: transition.to },
  });

  if (count === 1) {
    await tx.orderStatusHistory.create({
      data: { orderId, from: transition.from, to: transition.to, actorId },
    });
    return tx.order.findUniqueOrThrow({ where: { id: orderId } });
  }

  const current = await tx.order.findUnique({ where: { id: orderId } });

  if (!current) {
    throw new NotFoundException(`Order ${orderId} not found`);
  }

  const reason =
    current.status === transition.from && transition.guard
      ? transition.guard.requirement
      : `it must be ${transition.from}`;

  throw new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    message: `Cannot move order from ${current.status} to ${transition.to}: ${reason}`,
    currentStatus: current.status,
  });
}
