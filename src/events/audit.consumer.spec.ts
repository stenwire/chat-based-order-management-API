import { ConfigService } from '@nestjs/config';
import { AuditConsumer } from './audit.consumer';

describe('AuditConsumer', () => {
  const prisma = { auditLog: { createMany: jest.fn() } };
  const config = { get: () => 'false' } as unknown as ConfigService;
  const consumer = new AuditConsumer(prisma as any, {} as any, config);
  const channel = { ack: jest.fn(), nack: jest.fn() };

  const envelope = {
    id: 'evt-1',
    type: 'ChatClosed',
    aggregateId: 'order-1',
    occurredAt: '2026-12-10T10:00:00.000Z',
    payload: { orderId: 'order-1' },
  };
  const message = (content: string) => ({ content: Buffer.from(content) });

  beforeEach(() => jest.clearAllMocks());

  it('writes the event idempotently and acks', async () => {
    await consumer.onMessage(
      channel as any,
      message(JSON.stringify(envelope)) as any,
    );

    expect(prisma.auditLog.createMany).toHaveBeenCalledWith({
      data: [
        {
          eventId: 'evt-1',
          type: 'ChatClosed',
          aggregateId: 'order-1',
          payload: { orderId: 'order-1' },
          occurredAt: new Date('2026-12-10T10:00:00.000Z'),
        },
      ],
      skipDuplicates: true,
    });
    expect(channel.ack).toHaveBeenCalled();
  });

  it('dead-letters a malformed message without retrying', async () => {
    const msg = message('not json');

    await consumer.onMessage(channel as any, msg as any);

    expect(channel.nack).toHaveBeenCalledWith(msg, false, false);
    expect(prisma.auditLog.createMany).not.toHaveBeenCalled();
  });

  it('requeues when the write fails', async () => {
    prisma.auditLog.createMany.mockRejectedValueOnce(new Error('db down'));
    jest.spyOn(consumer['logger'], 'warn').mockImplementation(() => undefined);
    const msg = message(JSON.stringify(envelope));

    await consumer.onMessage(channel as any, msg as any);

    expect(channel.nack).toHaveBeenCalledWith(msg, false, true);
    expect(channel.ack).not.toHaveBeenCalled();
  });
});
