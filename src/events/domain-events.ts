import { Prisma } from '@prisma/client';

// aggregateId is always the order ID, so all events about one order are
// published in the order they were written.
export type DomainEvent =
  | {
      type: 'OrderCreated';
      aggregateId: string;
      payload: {
        orderId: string;
        userId: string;
        adminId: string | null;
        quantity: number;
        description: string;
      };
    }
  | {
      type: 'ChatClosed';
      aggregateId: string;
      payload: {
        orderId: string;
        chatRoomId: string;
        adminId: string;
        closingSummary: string;
      };
    }
  | {
      type: 'OrderCompleted';
      aggregateId: string;
      payload: { orderId: string; completedBy: string };
    };

export type DomainEventType = DomainEvent['type'];

export const ROUTING_KEYS: Record<DomainEventType, string> = {
  OrderCreated: 'order.created',
  ChatClosed: 'chat.closed',
  OrderCompleted: 'order.completed',
};

// What goes on the wire; `id` is the outbox row ID and the idempotency key.
export interface EventEnvelope {
  id: string;
  type: string;
  aggregateId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

// Must be called with the transaction that makes the state change.
export async function recordEvent(
  tx: Prisma.TransactionClient,
  event: DomainEvent,
): Promise<void> {
  await tx.outboxEvent.create({
    data: {
      aggregateId: event.aggregateId,
      type: event.type,
      payload: event.payload as Prisma.InputJsonObject,
    },
  });
}

export function parseEnvelope(content: Buffer): EventEnvelope {
  const value = JSON.parse(content.toString('utf8'));
  const valid =
    typeof value?.id === 'string' &&
    typeof value.type === 'string' &&
    typeof value.aggregateId === 'string' &&
    !Number.isNaN(Date.parse(value.occurredAt)) &&
    typeof value.payload === 'object' &&
    value.payload !== null;

  if (!valid) {
    throw new Error('Malformed event envelope');
  }
  return value;
}
