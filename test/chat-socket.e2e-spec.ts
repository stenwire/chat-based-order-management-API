import { ChatRoomStatus, OrderStatus, UserRole } from '@prisma/client';
import * as request from 'supertest';
import { Socket } from 'socket.io-client';
import {
  API,
  cleanDatabase,
  connectChat,
  createOrder,
  createTestApp,
  createUser,
  signAccessToken,
  TestContext,
  TestUser,
  waitForDisconnect,
} from './support';

describe('Chat socket (e2e)', () => {
  let ctx: TestContext;
  let owner: TestUser;
  let assignedAdmin: TestUser;
  let otherAdmin: TestUser;
  let stranger: TestUser;
  let orderId: string;
  const sockets: Socket[] = [];

  const connect = async (opts: Parameters<typeof connectChat>[1]) => {
    const connection = await connectChat(ctx.baseUrl, opts);
    sockets.push(connection.socket);
    return connection;
  };

  const expectRejected = async (
    opts: Parameters<typeof connectChat>[1],
    message: string,
  ) => {
    const { socket, error, history } = await connect(opts);
    expect(history).toBeUndefined();
    expect(error).toBe(message);
    await waitForDisconnect(socket);
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    await cleanDatabase(ctx.prisma);

    owner = await createUser(ctx, UserRole.USER, 'Owner');
    assignedAdmin = await createUser(ctx, UserRole.ADMIN, 'Assigned admin');
    orderId = (await createOrder(ctx, owner)).id;

    // Created after the order so it cannot be the assigned admin.
    otherAdmin = await createUser(ctx, UserRole.ADMIN, 'Other admin');
    stranger = await createUser(ctx, UserRole.USER, 'Stranger');
  });

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
  });

  afterAll(async () => {
    await cleanDatabase(ctx.prisma);
    await ctx.app.close();
  });

  describe('handshake authentication', () => {
    it('rejects a connection without a token', async () => {
      await expectRejected({ orderId }, 'Missing access token');
    });

    it('rejects a malformed token', async () => {
      await expectRejected(
        { orderId, token: 'not-a-jwt' },
        'Invalid or expired access token',
      );
    });

    it('rejects a token signed with another secret', async () => {
      const token = signAccessToken(
        ctx.jwt,
        { sub: owner.id, email: owner.email, role: owner.role },
        { secret: 'some-other-secret' },
      );
      await expectRejected(
        { orderId, token },
        'Invalid or expired access token',
      );
    });

    it('rejects an expired token', async () => {
      const token = signAccessToken(
        ctx.jwt,
        {
          sub: owner.id,
          email: owner.email,
          role: owner.role,
          exp: Math.floor(Date.now() / 1000) - 60,
        },
        {},
      );
      await expectRejected(
        { orderId, token },
        'Invalid or expired access token',
      );
    });

    it('rejects a valid token when no order is selected', async () => {
      await expectRejected({ token: owner.token }, 'Missing order ID');
    });
  });

  describe('room access', () => {
    it('rejects a user who is a stranger to the order', async () => {
      await expectRejected({ orderId, token: stranger.token }, 'Access denied');
    });

    it('ignores a spoofed uid in the query string', async () => {
      await expectRejected(
        { orderId, token: stranger.token, query: { uid: owner.id } },
        'Access denied',
      );
    });

    it('rejects an admin who is not assigned to the room', async () => {
      await expectRejected(
        { orderId, token: otherAdmin.token },
        'Access denied',
      );
    });

    it('lets the order owner join and receive history', async () => {
      const { history, error } = await connect({ orderId, token: owner.token });
      expect(error).toBeUndefined();
      expect(history).toEqual([]);
    });

    it('lets the assigned admin join', async () => {
      const { history, error } = await connect({
        orderId,
        token: assignedAdmin.token,
      });
      expect(error).toBeUndefined();
      expect(history).toEqual([]);
    });

    it('accepts the token from the Authorization header', async () => {
      const { history } = await connect({
        orderId,
        headerToken: assignedAdmin.token,
      });
      expect(history).toEqual([]);
    });

    it('attributes messages to the token subject', async () => {
      const { socket: ownerSocket } = await connect({
        orderId,
        token: owner.token,
      });
      const { socket: adminSocket } = await connect({
        orderId,
        token: assignedAdmin.token,
      });

      const received = new Promise<any>((resolve) =>
        adminSocket.once('message', resolve),
      );
      const ack = await ownerSocket.timeout(2000).emitWithAck('message', 'hi');

      expect(ack.success).toBe(true);
      expect(await received).toMatchObject({
        content: 'hi',
        userId: owner.id,
      });
    });
  });

  describe('closing a chat', () => {
    let roomId: string;
    let closingOrderId: string;
    let admin: TestUser;
    let unassignedAdmin: TestUser;

    const closeViaRest = (user: TestUser, closingSummary: string) =>
      request(ctx.app.getHttpServer())
        .patch(`${API}/chatrooms/${roomId}/status`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ closingSummary });

    beforeAll(async () => {
      closingOrderId = (await createOrder(ctx, owner)).id;
      const room = await ctx.prisma.chatRoom.findUniqueOrThrow({
        where: { orderId: closingOrderId },
      });
      roomId = room.id;
      [admin, unassignedAdmin] =
        room.adminId === assignedAdmin.id
          ? [assignedAdmin, otherAdmin]
          : [otherAdmin, assignedAdmin];
    });

    it('rejects the customer', async () => {
      const { socket } = await connect({
        orderId: closingOrderId,
        token: owner.token,
      });

      const ack = await socket
        .timeout(2000)
        .emitWithAck('closeChat', 'I am done');

      expect(ack).toEqual({
        success: false,
        error: 'Only the assigned admin can close this chat',
      });
    });

    it('rejects an admin who is not assigned to the room', async () => {
      await closeViaRest(unassignedAdmin, 'Not mine').expect(403);
    });

    it('lets the assigned admin close it and moves the order to PROCESSING', async () => {
      const { socket: ownerSocket } = await connect({
        orderId: closingOrderId,
        token: owner.token,
      });
      const { socket: adminSocket } = await connect({
        orderId: closingOrderId,
        token: admin.token,
      });
      const notified = new Promise((resolve) =>
        ownerSocket.once('chatClosed', resolve),
      );
      const ownerGone = waitForDisconnect(ownerSocket);

      const ack = await adminSocket
        .timeout(2000)
        .emitWithAck('closeChat', 'Resolved');

      expect(ack).toEqual({ success: true });
      expect(await notified).toEqual({
        orderId: closingOrderId,
        closingSummary: 'Resolved',
      });
      await ownerGone;

      const order = await ctx.prisma.order.findUniqueOrThrow({
        where: { id: closingOrderId },
        include: { chatRoom: true },
      });
      expect(order.status).toBe(OrderStatus.PROCESSING);
      expect(order.chatRoom).toMatchObject({
        status: ChatRoomStatus.CLOSED,
        closingSummary: 'Resolved',
      });
    });

    it('treats a second close as success without writing again', async () => {
      const before = await ctx.prisma.chatRoom.findUniqueOrThrow({
        where: { id: roomId },
      });

      const response = await closeViaRest(admin, 'Second summary').expect(200);

      expect(response.body).toMatchObject({
        status: ChatRoomStatus.CLOSED,
        closingSummary: 'Resolved',
      });
      const after = await ctx.prisma.chatRoom.findUniqueOrThrow({
        where: { id: roomId },
      });
      expect(after.updatedAt).toEqual(before.updatedAt);
    });

    it('still rejects other admins once the room is closed', async () => {
      await closeViaRest(unassignedAdmin, 'Not mine').expect(403);
    });
  });
});
