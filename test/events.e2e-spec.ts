import { UserRole } from '@prisma/client';
import * as amqp from 'amqplib';
import * as request from 'supertest';
import { AuditConsumer } from '../src/events/audit.consumer';
import { EventEnvelope } from '../src/events/domain-events';
import { OutboxPublisher } from '../src/events/outbox.publisher';
import {
  AUDIT_DEAD_LETTER_QUEUE,
  AUDIT_DELIVERY_LIMIT,
  AUDIT_QUEUE,
  EXCHANGE,
  RabbitMqBroker,
} from '../src/events/rabbitmq';
import {
  API,
  cleanDatabase,
  createOrder,
  createTestApp,
  createUser,
  TestContext,
  TestUser,
} from './support';

async function eventually<T>(
  check: () => Promise<T | undefined | false>,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('Domain events (e2e)', () => {
  let ctx: TestContext;
  let publisher: OutboxPublisher;
  let broker: RabbitMqBroker;
  let consumer: AuditConsumer;
  let connection: Awaited<ReturnType<typeof amqp.connect>>;
  let channel: amqp.Channel;
  let tapQueue: string;
  let owner: TestUser;
  let admin: TestUser;

  const http = () => request(ctx.app.getHttpServer());

  // Collects what reached the exchange, via a queue bound to every key.
  const takeFromTap = async (count: number) => {
    const messages: amqp.GetMessage[] = [];
    await eventually(async () => {
      const message = await channel.get(tapQueue, { noAck: true });
      if (message) messages.push(message);
      return messages.length >= count;
    });
    return messages;
  };

  const tapIsEmpty = async () =>
    (await channel.checkQueue(tapQueue)).messageCount === 0;

  const runLifecycle = async () => {
    const { id } = await createOrder(ctx, owner);
    const room = await ctx.prisma.chatRoom.findUniqueOrThrow({
      where: { orderId: id },
    });
    await http()
      .patch(`${API}/chatrooms/${room.id}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ closingSummary: 'Agreed' })
      .expect(200);
    await http()
      .patch(`${API}/orders/${id}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'COMPLETED' })
      .expect(200);
    return id;
  };

  const drainAll = async () => {
    while ((await publisher.drainOnce()).published > 0);
  };

  const makeDue = (orderId: string) =>
    ctx.prisma.outboxEvent.updateMany({
      where: { aggregateId: orderId, publishedAt: null },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });

  const envelope = (id: string): EventEnvelope => ({
    id,
    type: 'OrderCreated',
    aggregateId: `order-for-${id}`,
    occurredAt: new Date().toISOString(),
    payload: { orderId: `order-for-${id}` },
  });

  beforeAll(async () => {
    ctx = await createTestApp();
    publisher = ctx.app.get(OutboxPublisher);
    broker = ctx.app.get(RabbitMqBroker);
    consumer = ctx.app.get(AuditConsumer);

    await (await broker.createChannel()).close();
    connection = await amqp.connect(process.env.RABBITMQ_URL!);
    channel = await connection.createChannel();
    tapQueue = (await channel.assertQueue('', { exclusive: true })).queue;
    await channel.bindQueue(tapQueue, EXCHANGE, '#');
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await cleanDatabase(ctx.prisma);
    await channel.purgeQueue(tapQueue);
    await channel.purgeQueue(AUDIT_DEAD_LETTER_QUEUE);
    owner = await createUser(ctx, UserRole.USER, 'Owner');
    admin = await createUser(ctx, UserRole.ADMIN, 'Admin');
  });

  afterAll(async () => {
    await connection.close();
    await cleanDatabase(ctx.prisma);
    await ctx.app.close();
  });

  it('a full order lifecycle publishes exactly OrderCreated, ChatClosed, OrderCompleted', async () => {
    const orderId = await runLifecycle();

    const outbox = await ctx.prisma.outboxEvent.findMany({
      orderBy: { sequence: 'asc' },
    });
    expect(outbox.map((row) => row.type)).toEqual([
      'OrderCreated',
      'ChatClosed',
      'OrderCompleted',
    ]);
    expect(outbox.every((row) => row.publishedAt === null)).toBe(true);

    await drainAll();

    const messages = await takeFromTap(3);
    expect(await tapIsEmpty()).toBe(true);
    expect(messages.map((m) => m.fields.routingKey)).toEqual([
      'order.created',
      'chat.closed',
      'order.completed',
    ]);
    const bodies = messages.map((m) => JSON.parse(m.content.toString()));
    expect(bodies.map((b) => b.id)).toEqual(outbox.map((row) => row.id));
    expect(messages.map((m) => m.properties.messageId)).toEqual(
      outbox.map((row) => row.id),
    );
    bodies.forEach((body) => expect(body.aggregateId).toBe(orderId));
    expect(bodies[1].payload).toMatchObject({
      adminId: admin.id,
      closingSummary: 'Agreed',
    });

    const published = await ctx.prisma.outboxEvent.count({
      where: { publishedAt: { not: null } },
    });
    expect(published).toBe(3);

    // The audit consumer records each event once.
    const audit = await eventually(async () => {
      const rows = await ctx.prisma.auditLog.findMany({
        where: { aggregateId: orderId },
      });
      return rows.length === 3 && rows;
    });
    expect(audit.map((row) => row.eventId).sort()).toEqual(
      outbox.map((row) => row.id).sort(),
    );
  });

  it('leaves a row unpublished when publishing fails and sends it on retry', async () => {
    const { id } = await createOrder(ctx, owner);
    jest
      .spyOn(broker, 'publish')
      .mockRejectedValueOnce(new Error('broker unavailable'));

    await expect(publisher.drainOnce()).resolves.toEqual({
      published: 0,
      failed: 1,
    });

    const failed = await ctx.prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: id },
    });
    expect(failed).toMatchObject({
      publishedAt: null,
      attempts: 1,
      lastError: 'broker unavailable',
    });
    expect(failed.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(await tapIsEmpty()).toBe(true);

    // Not due yet: the backoff is respected.
    await expect(publisher.drainOnce()).resolves.toEqual({
      published: 0,
      failed: 0,
    });

    await makeDue(id);
    await expect(publisher.drainOnce()).resolves.toEqual({
      published: 1,
      failed: 0,
    });

    const [message] = await takeFromTap(1);
    expect(message.properties.messageId).toBe(failed.id);
    const sent = await ctx.prisma.outboxEvent.findUniqueOrThrow({
      where: { id: failed.id },
    });
    expect(sent).toMatchObject({ attempts: 2, lastError: null });
    expect(sent.publishedAt).not.toBeNull();
  });

  it('holds back later events for an order until the earlier one is sent', async () => {
    const { id } = await createOrder(ctx, owner);
    const room = await ctx.prisma.chatRoom.findUniqueOrThrow({
      where: { orderId: id },
    });
    await http()
      .patch(`${API}/chatrooms/${room.id}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ closingSummary: 'Agreed' })
      .expect(200);
    jest
      .spyOn(broker, 'publish')
      .mockRejectedValueOnce(new Error('broker unavailable'));

    await publisher.drainOnce();
    await publisher.drainOnce();

    expect(await tapIsEmpty()).toBe(true);
    expect(
      await ctx.prisma.outboxEvent.count({ where: { publishedAt: null } }),
    ).toBe(2);

    await makeDue(id);
    await drainAll();

    const messages = await takeFromTap(2);
    expect(messages.map((m) => m.properties.type)).toEqual([
      'OrderCreated',
      'ChatClosed',
    ]);
  });

  it('records a redelivered event only once', async () => {
    const handle = jest.spyOn(consumer, 'handle');
    const duplicate = envelope('evt-duplicate');

    await broker.publish(duplicate);
    await broker.publish(duplicate);

    await eventually(async () => handle.mock.calls.length >= 2);
    await Promise.all(handle.mock.results.map((result) => result.value));
    expect(
      await ctx.prisma.auditLog.count({ where: { eventId: duplicate.id } }),
    ).toBe(1);
  });

  it('dead-letters a message that keeps failing', async () => {
    const handle = jest
      .spyOn(consumer, 'handle')
      .mockRejectedValue(new Error('audit store down'));
    jest.spyOn(consumer['logger'], 'warn').mockImplementation(() => undefined);
    const poison = envelope('evt-poison');

    await broker.publish(poison);

    const dead = await eventually(() =>
      channel.get(AUDIT_DEAD_LETTER_QUEUE, { noAck: true }),
    );
    expect(dead.properties.messageId).toBe(poison.id);
    expect(handle.mock.calls.length).toBeGreaterThanOrEqual(
      AUDIT_DELIVERY_LIMIT,
    );
    expect((await channel.checkQueue(AUDIT_QUEUE)).messageCount).toBe(0);
  });

  it('dead-letters a malformed message immediately', async () => {
    const handle = jest.spyOn(consumer, 'handle');
    jest.spyOn(consumer['logger'], 'error').mockImplementation(() => undefined);

    channel.publish(EXCHANGE, 'order.created', Buffer.from('not json'), {
      messageId: 'garbage',
    });

    const dead = await eventually(() =>
      channel.get(AUDIT_DEAD_LETTER_QUEUE, { noAck: true }),
    );
    expect(dead.content.toString()).toBe('not json');
    expect(handle).not.toHaveBeenCalled();
  });
});
