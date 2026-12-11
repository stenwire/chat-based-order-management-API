import { UserRole } from '@prisma/client';
import * as request from 'supertest';
import {
  API,
  cleanDatabase,
  connectChat,
  createOrder,
  createTestApp,
  createUser,
  TestContext,
  TestUser,
} from './support';

describe('Admin assignment (e2e)', () => {
  let ctx: TestContext;
  let owner: TestUser;

  const http = () => request(ctx.app.getHttpServer());

  const roomFor = (orderId: string) =>
    ctx.prisma.chatRoom.findUniqueOrThrow({ where: { orderId } });

  const claim = (roomId: string, user: TestUser) =>
    http()
      .post(`${API}/chatrooms/${roomId}/claim`)
      .set('Authorization', `Bearer ${user.token}`);

  beforeEach(async () => {
    await cleanDatabase(ctx.prisma);
    owner = await createUser(ctx, UserRole.USER, 'Owner');
  });

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await cleanDatabase(ctx.prisma);
    await ctx.app.close();
  });

  it('creates the order with an unassigned room when no admin exists', async () => {
    const order = await createOrder(ctx, owner);

    expect(order.status).toBe('REVIEW');
    expect((await roomFor(order.id)).adminId).toBeNull();
  });

  it('balances new rooms across admins by open load, ties by ID', async () => {
    const admins = [
      await createUser(ctx, UserRole.ADMIN, 'Admin 1'),
      await createUser(ctx, UserRole.ADMIN, 'Admin 2'),
    ].sort((a, b) => a.id.localeCompare(b.id));

    const assigned: string[] = [];
    for (let i = 0; i < 4; i++) {
      const { id } = await createOrder(ctx, owner);
      assigned.push((await roomFor(id)).adminId!);
    }

    const [low, high] = admins.map((admin) => admin.id);
    expect(assigned).toEqual([low, high, low, high]);
  });

  it('counts only OPEN rooms when balancing', async () => {
    const [first, second] = [
      await createUser(ctx, UserRole.ADMIN, 'Admin 1'),
      await createUser(ctx, UserRole.ADMIN, 'Admin 2'),
    ].sort((a, b) => a.id.localeCompare(b.id));

    // Assigned first, second, first: first holds 2 rooms, second holds 1.
    const [a, b, c] = [
      await createOrder(ctx, owner),
      await createOrder(ctx, owner),
      await createOrder(ctx, owner),
    ];
    expect((await roomFor(a.id)).adminId).toBe(first.id);
    expect((await roomFor(b.id)).adminId).toBe(second.id);
    expect((await roomFor(c.id)).adminId).toBe(first.id);

    await http()
      .patch(`${API}/chatrooms/${(await roomFor(a.id)).id}/status`)
      .set('Authorization', `Bearer ${first.token}`)
      .send({ closingSummary: 'Done' })
      .expect(200);

    // Open rooms are now 1 each, so the tie goes to first. Counting all
    // rooms (2 vs 1) would have picked second.
    const next = await createOrder(ctx, owner);
    expect((await roomFor(next.id)).adminId).toBe(first.id);
  });

  describe('claiming an unassigned room', () => {
    let roomId: string;
    let orderId: string;
    let admin: TestUser;
    let rival: TestUser;

    beforeEach(async () => {
      orderId = (await createOrder(ctx, owner)).id;
      roomId = (await roomFor(orderId)).id;
      admin = await createUser(ctx, UserRole.ADMIN, 'Claimer');
      rival = await createUser(ctx, UserRole.ADMIN, 'Rival');
    });

    it('assigns the room to the claiming admin, who can then join', async () => {
      const response = await claim(roomId, admin).expect(200);

      expect(response.body.data.adminId).toBe(admin.id);
      const { history, error, socket } = await connectChat(ctx.baseUrl, {
        orderId,
        token: admin.token,
      });
      socket.disconnect();
      expect(error).toBeUndefined();
      expect(history).toEqual([]);
    });

    it('lets only one of two concurrent claims win', async () => {
      const responses = await Promise.all([
        claim(roomId, admin),
        claim(roomId, rival),
      ]);

      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = responses.find((r) => r.status === 200)!.body.data.adminId;
      expect((await roomFor(orderId)).adminId).toBe(winner);
    });

    it('is idempotent for the admin who already holds it', async () => {
      await claim(roomId, admin).expect(200);
      await claim(roomId, admin).expect(200);
      await claim(roomId, rival).expect(409);
    });

    it('is admin only', async () => {
      await claim(roomId, owner).expect(403);
    });

    it('returns 404 for an unknown room', async () => {
      await claim('00000000-0000-0000-0000-000000000000', admin).expect(404);
    });
  });
});
