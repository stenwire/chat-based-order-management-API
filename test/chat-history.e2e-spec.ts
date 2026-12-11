import { UserRole } from '@prisma/client';
import { Socket } from 'socket.io-client';
import * as request from 'supertest';
import {
  API,
  cleanDatabase,
  connectChat,
  createOrder,
  createTestApp,
  createUser,
  HistoryPage,
  TestContext,
  TestUser,
} from './support';

const SEEDED = 120;

describe('Reliable, paginated chat (e2e)', () => {
  let ctx: TestContext;
  let owner: TestUser;
  let admin: TestUser;
  let orderId: string;
  let roomId: string;
  let allIds: string[];
  const sockets: Socket[] = [];

  const join = async (user: TestUser, order = orderId) => {
    const connection = await connectChat(ctx.baseUrl, {
      orderId: order,
      token: user.token,
    });
    sockets.push(connection.socket);
    expect(connection.error).toBeUndefined();
    return connection;
  };

  const send = (socket: Socket, content: string, clientMessageId: string) =>
    socket.timeout(2000).emitWithAck('message', { content, clientMessageId });

  const loadHistory = (socket: Socket, query: object) =>
    socket.timeout(2000).emitWithAck('loadHistory', query);

  const ids = (page: HistoryPage) => page.messages.map((m) => m.id);

  beforeAll(async () => {
    ctx = await createTestApp();
    await cleanDatabase(ctx.prisma);
    owner = await createUser(ctx, UserRole.USER, 'Owner');
    admin = await createUser(ctx, UserRole.ADMIN, 'Admin');
    orderId = (await createOrder(ctx, owner)).id;
    roomId = (
      await ctx.prisma.chatRoom.findUniqueOrThrow({ where: { orderId } })
    ).id;

    // Messages 60-64 share one timestamp, so paging must break ties by ID.
    const start = Date.UTC(2026, 0, 1);
    await ctx.prisma.message.createMany({
      data: Array.from({ length: SEEDED }, (_, i) => ({
        chatRoomId: roomId,
        userId: i % 2 ? admin.id : owner.id,
        content: `seed ${i}`,
        createdAt: new Date(start + (i >= 60 && i < 65 ? 60 : i) * 1000),
      })),
    });
    allIds = (
      await ctx.prisma.message.findMany({
        where: { chatRoomId: roomId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      })
    ).map((m) => m.id);
  });

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
  });

  afterAll(async () => {
    await cleanDatabase(ctx.prisma);
    await ctx.app.close();
  });

  describe('history over the socket', () => {
    it('sends only the latest 50 messages on connect, oldest first', async () => {
      const { page } = await join(owner);

      expect(ids(page!)).toEqual(allIds.slice(-50));
      expect(page!.hasMore).toBe(true);
      expect(page!.nextBefore).toBe(allIds[SEEDED - 50]);
    });

    it('pages back with loadHistory until every message was seen exactly once', async () => {
      const { socket, page } = await join(owner);
      const pages = [ids(page!)];

      let cursor = page!.nextBefore;
      while (cursor) {
        const ack = await loadHistory(socket, { before: cursor });
        expect(ack.success).toBe(true);
        pages.unshift(ids(ack));
        cursor = ack.nextBefore;
        if (!ack.hasMore) expect(cursor).toBeNull();
      }

      expect(pages.map((p) => p.length)).toEqual([20, 50, 50]);
      expect(pages.flat()).toEqual(allIds);
    });

    it('honours a smaller limit', async () => {
      const { socket } = await join(owner);

      const ack = await loadHistory(socket, {
        before: allIds[100],
        limit: 10,
      });

      expect(ack.messages.map((m: { id: string }) => m.id)).toEqual(
        allIds.slice(90, 100),
      );
      expect(ack.hasMore).toBe(true);
    });

    it('rejects a cursor that is not a message in this chat', async () => {
      const { socket } = await join(owner);

      const ack = await loadHistory(socket, {
        before: '00000000-0000-0000-0000-000000000000',
      });

      expect(ack).toEqual({
        success: false,
        error: '`before` is not a message in this chat',
      });
    });
  });

  describe('GET /chatrooms/:id/messages', () => {
    const page = (user: TestUser, query = '') =>
      request(ctx.app.getHttpServer())
        .get(`${API}/chatrooms/${roomId}/messages${query}`)
        .set('Authorization', `Bearer ${user.token}`);

    it('pages the same way as the socket', async () => {
      const first = (await page(owner).expect(200)).body.data;
      const second = (
        await page(owner, `?before=${first.nextBefore}&limit=30`).expect(200)
      ).body.data;

      expect(ids(first)).toEqual(allIds.slice(-50));
      expect(ids(second)).toEqual(allIds.slice(-80, -50));
      expect(second.hasMore).toBe(true);
    });

    it('is open to the owner and admins only', async () => {
      const otherAdmin = await createUser(ctx, UserRole.ADMIN, 'Other admin');
      const stranger = await createUser(ctx, UserRole.USER, 'Stranger');

      await page(otherAdmin).expect(200);
      await page(stranger).expect(403);
    });

    it('validates the query', async () => {
      await page(owner, '?limit=0').expect(400);
      await page(owner, '?limit=51').expect(400);
      await page(owner, '?before=nope').expect(400);
    });
  });

  describe('idempotent sends', () => {
    const storedWith = (clientMessageId: string) =>
      ctx.prisma.message.count({
        where: { chatRoomId: roomId, clientMessageId },
      });

    it('acks a resend with the stored message and broadcasts it once', async () => {
      const { socket: ownerSocket } = await join(owner);
      const { socket: adminSocket } = await join(admin);
      const received: unknown[] = [];
      adminSocket.on('message', (message) => received.push(message));

      const first = await send(ownerSocket, 'Can you ship Friday?', 'resend-1');
      const again = await send(ownerSocket, 'Can you ship Friday?', 'resend-1');

      expect(first).toMatchObject({ success: true, duplicate: false });
      expect(again).toMatchObject({ success: true, duplicate: true });
      expect(again.message.id).toBe(first.message.id);
      expect(await storedWith('resend-1')).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(received).toHaveLength(1);
    });

    it('stores one message when the same send races itself', async () => {
      const { socket } = await join(owner);

      const acks = await Promise.all([
        send(socket, 'racing', 'race-1'),
        send(socket, 'racing', 'race-1'),
      ]);

      expect(acks.every((ack) => ack.success)).toBe(true);
      expect(acks[0].message.id).toBe(acks[1].message.id);
      expect(acks.map((ack) => ack.duplicate).sort()).toEqual([false, true]);
      expect(await storedWith('race-1')).toBe(1);
    });

    it("refuses another user's clientMessageId in the same room", async () => {
      const { socket: ownerSocket } = await join(owner);
      const { socket: adminSocket } = await join(admin);
      await send(ownerSocket, 'mine', 'shared-id');

      const ack = await send(adminSocket, 'also mine?', 'shared-id');

      expect(ack).toEqual({
        success: false,
        error:
          'clientMessageId is already used by another message in this chat',
      });
    });

    it('allows the same clientMessageId in a different room', async () => {
      const otherOrder = (await createOrder(ctx, owner)).id;
      const { socket: here } = await join(owner);
      const { socket: there } = await join(owner, otherOrder);

      const a = await send(here, 'one', 'per-room-id');
      const b = await send(there, 'two', 'per-room-id');

      expect(a.duplicate).toBe(false);
      expect(b.duplicate).toBe(false);
      expect(a.message.id).not.toBe(b.message.id);
    });
  });
});
