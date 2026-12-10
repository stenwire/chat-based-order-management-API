import { ConfigService } from '@nestjs/config';
import { OutboxPublisher, retryDelayMs } from './outbox.publisher';

describe('OutboxPublisher', () => {
  const tx = {
    $queryRaw: jest.fn(),
    outboxEvent: { update: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((callback) => callback(tx)) };
  const broker = { publish: jest.fn() };
  const config = { get: () => undefined } as unknown as ConfigService;
  const publisher = new OutboxPublisher(prisma as any, broker as any, config);

  const row = (id: string, attempts = 0) => ({
    id,
    aggregateId: `order-${id}`,
    type: 'OrderCreated',
    payload: { orderId: `order-${id}` },
    createdAt: new Date('2026-12-10T10:00:00.000Z'),
    attempts,
  });

  beforeEach(() => jest.clearAllMocks());

  it('publishes each row and marks it published', async () => {
    tx.$queryRaw.mockResolvedValueOnce([row('a'), row('b')]);

    await expect(publisher.drainOnce()).resolves.toEqual({
      published: 2,
      failed: 0,
    });

    expect(broker.publish).toHaveBeenCalledWith({
      id: 'a',
      type: 'OrderCreated',
      aggregateId: 'order-a',
      occurredAt: '2026-12-10T10:00:00.000Z',
      payload: { orderId: 'order-a' },
    });
    expect(tx.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'a' },
      data: { publishedAt: expect.any(Date), attempts: 1, lastError: null },
    });
  });

  it('leaves a failed row unpublished with backoff and stops the batch', async () => {
    tx.$queryRaw.mockResolvedValueOnce([row('a', 2), row('b')]);
    broker.publish.mockRejectedValueOnce(new Error('connection refused'));
    const before = Date.now();

    await expect(publisher.drainOnce()).resolves.toEqual({
      published: 0,
      failed: 1,
    });

    expect(broker.publish).toHaveBeenCalledTimes(1);
    const { data } = tx.outboxEvent.update.mock.calls[0][0];
    expect(data).toMatchObject({
      attempts: 3,
      lastError: 'connection refused',
    });
    expect(data.publishedAt).toBeUndefined();
    expect(data.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
      before + retryDelayMs(3),
    );
  });

  it('backs off exponentially up to one minute', () => {
    expect([1, 2, 3, 4, 7, 20].map(retryDelayMs)).toEqual([
      1000, 2000, 4000, 8000, 60_000, 60_000,
    ]);
  });
});
