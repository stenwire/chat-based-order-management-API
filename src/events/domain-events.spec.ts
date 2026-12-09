import { parseEnvelope, recordEvent } from './domain-events';

describe('domain events', () => {
  const envelope = {
    id: 'evt-1',
    type: 'OrderCreated',
    aggregateId: 'order-1',
    occurredAt: '2026-12-10T10:00:00.000Z',
    payload: { orderId: 'order-1' },
  };

  it('parses a well-formed envelope', () => {
    expect(parseEnvelope(Buffer.from(JSON.stringify(envelope)))).toEqual(
      envelope,
    );
  });

  it.each([
    ['invalid JSON', 'not json'],
    ['a missing id', JSON.stringify({ ...envelope, id: undefined })],
    ['a bad timestamp', JSON.stringify({ ...envelope, occurredAt: 'soon' })],
    ['a null payload', JSON.stringify({ ...envelope, payload: null })],
  ])('rejects %s', (_, raw) => {
    expect(() => parseEnvelope(Buffer.from(raw))).toThrow();
  });

  it('records the event through the given transaction', async () => {
    const tx = { outboxEvent: { create: jest.fn() } };

    await recordEvent(tx as any, {
      type: 'OrderCompleted',
      aggregateId: 'order-1',
      payload: { orderId: 'order-1', completedBy: 'admin-1' },
    });

    expect(tx.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        aggregateId: 'order-1',
        type: 'OrderCompleted',
        payload: { orderId: 'order-1', completedBy: 'admin-1' },
      },
    });
  });
});
