import { ChatRoomStatus, OrderStatus, UserRole } from '@prisma/client';
import * as request from 'supertest';
import {
  API,
  cleanDatabase,
  createOrder,
  createTestApp,
  createUser,
  TestContext,
  TestUser,
} from './support';

const { REVIEW, PROCESSING, COMPLETED } = OrderStatus;

describe('Order state machine (e2e)', () => {
  let ctx: TestContext;
  let owner: TestUser;
  let admin: TestUser;

  const http = () => request(ctx.app.getHttpServer());

  const setStatus = (orderId: string, status: string, user = admin) =>
    http()
      .patch(`${API}/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ status });

  const closeChat = async (orderId: string) => {
    const room = await ctx.prisma.chatRoom.findUniqueOrThrow({
      where: { orderId },
    });
    await http()
      .patch(`${API}/chatrooms/${room.id}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ closingSummary: 'Agreed' })
      .expect(200);
  };

  const orderIn = async (status: OrderStatus) => {
    const { id } = await createOrder(ctx, owner);
    if (status !== REVIEW) await closeChat(id);
    if (status === COMPLETED) await setStatus(id, COMPLETED).expect(200);
    return id;
  };

  const statusOf = async (orderId: string) =>
    (await ctx.prisma.order.findUniqueOrThrow({ where: { id: orderId } }))
      .status;

  beforeAll(async () => {
    ctx = await createTestApp();
    await cleanDatabase(ctx.prisma);
    owner = await createUser(ctx, UserRole.USER, 'Owner');
    admin = await createUser(ctx, UserRole.ADMIN, 'Admin');
  });

  afterAll(async () => {
    await cleanDatabase(ctx.prisma);
    await ctx.app.close();
  });

  it('follows REVIEW -> PROCESSING (chat close) -> COMPLETED (admin)', async () => {
    const { id } = await createOrder(ctx, owner);
    expect(await statusOf(id)).toBe(REVIEW);

    await closeChat(id);
    expect(await statusOf(id)).toBe(PROCESSING);

    const response = await setStatus(id, COMPLETED).expect(200);
    expect(response.body.data.status).toBe(COMPLETED);
  });

  describe('PATCH /orders/:id/status rejects illegal transitions', () => {
    it.each([
      [REVIEW, REVIEW, 400],
      [REVIEW, PROCESSING, 400],
      [REVIEW, COMPLETED, 409],
      [PROCESSING, REVIEW, 400],
      [PROCESSING, PROCESSING, 400],
      [COMPLETED, REVIEW, 400],
      [COMPLETED, PROCESSING, 400],
      [COMPLETED, COMPLETED, 409],
    ])('%s -> %s is refused with %i', async (from, to, code) => {
      const id = await orderIn(from);

      const response = await setStatus(id, to).expect(code);

      if (code === 409) {
        expect(response.body.data.currentStatus).toBe(from);
      }
      expect(await statusOf(id)).toBe(from);
    });

    it('refuses COMPLETED while the chat is still OPEN', async () => {
      const { id } = await createOrder(ctx, owner);
      // Only reachable by editing the database: the API never allows it.
      await ctx.prisma.order.update({
        where: { id },
        data: { status: PROCESSING },
      });

      const response = await setStatus(id, COMPLETED).expect(409);

      expect(response.body.message).toContain('chat must be CLOSED');
      expect(await statusOf(id)).toBe(PROCESSING);
    });

    it('refuses an unknown status', async () => {
      const id = await orderIn(PROCESSING);
      await setStatus(id, 'SHIPPED').expect(400);
    });

    it('is admin only', async () => {
      const id = await orderIn(PROCESSING);
      await setStatus(id, COMPLETED, owner).expect(403);
    });

    it('returns 404 for a missing order', async () => {
      await setStatus('00000000-0000-0000-0000-000000000000', COMPLETED).expect(
        404,
      );
    });
  });

  describe('general PATCH /orders/:id', () => {
    it('rejects status', async () => {
      const { id } = await createOrder(ctx, owner);

      const response = await http()
        .patch(`${API}/orders/${id}`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ status: COMPLETED })
        .expect(400);

      expect(response.body.data.errors).toContain(
        'status cannot be changed here; use PATCH /orders/:id/status',
      );
      expect(await statusOf(id)).toBe(REVIEW);
    });

    it('still updates other fields and ignores a client-supplied id', async () => {
      const { id } = await createOrder(ctx, owner);

      const response = await http()
        .patch(`${API}/orders/${id}`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ description: 'Updated', id: 'hijacked-id' })
        .expect(200);

      expect(response.body.data).toMatchObject({ id, description: 'Updated' });
    });
  });

  it('lets exactly one of several concurrent completions win', async () => {
    const id = await orderIn(PROCESSING);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => setStatus(id, COMPLETED)),
    );

    const codes = responses.map((r) => r.status).sort();
    expect(codes).toEqual([200, 409, 409, 409, 409]);
    responses
      .filter((r) => r.status === 409)
      .forEach((r) => expect(r.body.data.currentStatus).toBe(COMPLETED));
    expect(await statusOf(id)).toBe(COMPLETED);
  });

  it('rolls back a chat close if the order already left REVIEW', async () => {
    const { id } = await createOrder(ctx, owner);
    await ctx.prisma.order.update({
      where: { id },
      data: { status: COMPLETED },
    });
    const room = await ctx.prisma.chatRoom.findUniqueOrThrow({
      where: { orderId: id },
    });

    await http()
      .patch(`${API}/chatrooms/${room.id}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ closingSummary: 'Too late' })
      .expect(409);

    const after = await ctx.prisma.chatRoom.findUniqueOrThrow({
      where: { id: room.id },
    });
    expect(after.status).toBe(ChatRoomStatus.OPEN);
    expect(after.closingSummary).toBeNull();
  });

  describe('DELETE /orders/:id', () => {
    it('deletes a REVIEW order together with its chat', async () => {
      const { id } = await createOrder(ctx, owner);

      await http()
        .delete(`${API}/orders/${id}`)
        .set('Authorization', `Bearer ${owner.token}`)
        .expect(200);

      expect(await ctx.prisma.order.findUnique({ where: { id } })).toBeNull();
      expect(
        await ctx.prisma.chatRoom.findUnique({ where: { orderId: id } }),
      ).toBeNull();
    });

    it('refuses to delete an order past REVIEW', async () => {
      const id = await orderIn(PROCESSING);

      const response = await http()
        .delete(`${API}/orders/${id}`)
        .set('Authorization', `Bearer ${owner.token}`)
        .expect(409);

      expect(response.body.data.currentStatus).toBe(PROCESSING);
      expect(await statusOf(id)).toBe(PROCESSING);
    });
  });

  describe('GET /orders/:id/history', () => {
    const history = (orderId: string, user: TestUser) =>
      http()
        .get(`${API}/orders/${orderId}/history`)
        .set('Authorization', `Bearer ${user.token}`);

    it('records every change with its actor, oldest first', async () => {
      const id = await orderIn(COMPLETED);

      const {
        body: { data: body },
      } = await history(id, owner).expect(200);

      expect(body).toEqual([
        { from: null, to: REVIEW, actorId: owner.id, at: expect.any(String) },
        {
          from: REVIEW,
          to: PROCESSING,
          actorId: admin.id,
          at: expect.any(String),
        },
        {
          from: PROCESSING,
          to: COMPLETED,
          actorId: admin.id,
          at: expect.any(String),
        },
      ]);
      const times = body.map((entry) => Date.parse(entry.at));
      expect([...times].sort((a, b) => a - b)).toEqual(times);
    });

    it('adds nothing for a refused transition', async () => {
      const { id } = await createOrder(ctx, owner);
      await setStatus(id, COMPLETED).expect(409);

      const {
        body: { data: body },
      } = await history(id, owner).expect(200);

      expect(body).toHaveLength(1);
    });

    it('is readable by any admin but not by other users', async () => {
      const { id } = await createOrder(ctx, owner);
      const otherAdmin = await createUser(ctx, UserRole.ADMIN, 'Other admin');
      const stranger = await createUser(ctx, UserRole.USER, 'Stranger');

      await history(id, otherAdmin).expect(200);
      await history(id, stranger).expect(403);
      await history('00000000-0000-0000-0000-000000000000', owner).expect(404);
    });

    it('is deleted with its order', async () => {
      const { id } = await createOrder(ctx, owner);

      await http()
        .delete(`${API}/orders/${id}`)
        .set('Authorization', `Bearer ${owner.token}`)
        .expect(200);

      expect(
        await ctx.prisma.orderStatusHistory.count({ where: { orderId: id } }),
      ).toBe(0);
    });
  });
});
