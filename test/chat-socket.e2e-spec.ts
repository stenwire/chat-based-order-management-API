import { ChatRoomStatus, OrderStatus, UserRole } from '@prisma/client';
import * as request from 'supertest';
import { randomUUID } from 'crypto';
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
      const ack = await ownerSocket.timeout(2000).emitWithAck('message', {
        content: 'hi',
        clientMessageId: randomUUID(),
      });

      expect(ack.success).toBe(true);
      expect(await received).toMatchObject({
        content: 'hi',
        userId: owner.id,
      });
    });
  });

  describe('token expiry', () => {
    const shortLivedToken = (seconds: number) =>
      signAccessToken(
        ctx.jwt,
        {
          sub: owner.id,
          email: owner.email,
          role: owner.role,
          exp: Math.floor(Date.now() / 1000) + seconds,
        },
        {},
      );

    const sleep = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));

    it('disconnects the socket when its access token expires', async () => {
      const { socket, history } = await connect({
        orderId,
        token: shortLivedToken(2),
      });
      expect(history).toBeDefined();
      const expired = new Promise<string>((resolve) =>
        socket.once('error', (error) => resolve(error.message)),
      );

      expect(await expired).toBe('Access token expired');
      await waitForDisconnect(socket);
    }, 10_000);

    it('keeps the socket open after reauthenticating with a fresh token', async () => {
      const { socket } = await connect({ orderId, token: shortLivedToken(2) });

      const ack = await socket
        .timeout(2000)
        .emitWithAck('reauthenticate', { token: owner.token });
      expect(ack).toMatchObject({
        success: true,
        expiresAt: expect.any(String),
      });

      await sleep(3000);
      expect(socket.connected).toBe(true);
      const sent = await socket.timeout(2000).emitWithAck('message', {
        content: 'still here',
        clientMessageId: randomUUID(),
      });
      expect(sent.success).toBe(true);
    }, 10_000);

    it("refuses to reauthenticate with another user's token", async () => {
      const { socket } = await connect({ orderId, token: owner.token });

      const ack = await socket
        .timeout(2000)
        .emitWithAck('reauthenticate', { token: stranger.token });

      expect(ack).toEqual({
        success: false,
        error: 'Token belongs to a different user',
      });
    });
  });

  describe('message input', () => {
    const send = (socket: Socket, payload: unknown) =>
      socket
        .timeout(2000)
        .emitWithAck(
          'message',
          typeof payload === 'object'
            ? { clientMessageId: randomUUID(), ...payload }
            : payload,
        );

    const messageCount = () =>
      ctx.prisma.message.count({ where: { chatRoom: { orderId } } });

    const joinAsOwner = async () =>
      (await connect({ orderId, token: owner.token })).socket;

    it.each([
      ['empty', { content: '' }, 'content cannot be empty'],
      ['whitespace-only', { content: '   ' }, 'content cannot be empty'],
      [
        'oversized',
        { content: 'a'.repeat(2001) },
        'content must be shorter than or equal to 2000 characters',
      ],
      ['a bare string (old protocol)', 'hello', 'content cannot be empty'],
      [
        'a message without clientMessageId',
        { content: 'hi', clientMessageId: undefined },
        'clientMessageId must be',
      ],
    ])('rejects %s without saving it', async (_, payload, error) => {
      const socket = await joinAsOwner();
      const before = await messageCount();

      const ack = await send(socket, payload);

      expect(ack.success).toBe(false);
      expect(ack.error).toContain(error);
      expect(await messageCount()).toBe(before);
    });

    it('stores trimmed content and acks with the stored message', async () => {
      const socket = await joinAsOwner();

      const ack = await send(socket, { content: '  padded  ' });

      expect(ack).toMatchObject({
        success: true,
        message: { content: 'padded', userId: owner.id },
      });
    });

    it('rate-limits a socket to 10 messages per 10 seconds', async () => {
      const socket = await joinAsOwner();
      const before = await messageCount();

      const acks = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          send(socket, { content: `#${i}` }),
        ),
      );

      const rejected = acks.filter((ack) => !ack.success);
      expect(acks.filter((ack) => ack.success)).toHaveLength(10);
      expect(rejected).toHaveLength(2);
      rejected.forEach((ack) =>
        expect(ack.error).toContain('Rate limit exceeded'),
      );
      expect(await messageCount()).toBe(before + 10);
    });

    it('rejects an oversized closing summary and keeps the room open', async () => {
      const { socket } = await connect({ orderId, token: assignedAdmin.token });

      const ack = await socket
        .timeout(2000)
        .emitWithAck('closeChat', { closingSummary: 'a'.repeat(1001) });

      expect(ack.success).toBe(false);
      expect(ack.error).toContain('1000 characters');
      const room = await ctx.prisma.chatRoom.findUniqueOrThrow({
        where: { orderId },
      });
      expect(room.status).toBe(ChatRoomStatus.OPEN);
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
        .emitWithAck('closeChat', { closingSummary: 'I am done' });

      expect(ack).toEqual({
        success: false,
        error: 'Only the assigned admin can close this chat',
      });
    });

    it('rejects an admin who is not assigned to the room', async () => {
      await closeViaRest(unassignedAdmin, 'Not mine').expect(403);
    });

    it.each([
      ['a whitespace-only', '   ', 'closingSummary cannot be empty'],
      [
        'an oversized',
        'a'.repeat(1001),
        'closingSummary must be shorter than or equal to 1000 characters',
      ],
    ])(
      'rejects %s summary over REST, as the socket does, and keeps the room open',
      async (_, closingSummary, error) => {
        const response = await closeViaRest(admin, closingSummary).expect(400);

        expect(response.body).toMatchObject({
          status: 'failed',
          message: 'Validation failed',
          data: { errors: [error] },
        });
        const room = await ctx.prisma.chatRoom.findUniqueOrThrow({
          where: { id: roomId },
        });
        expect(room.status).toBe(ChatRoomStatus.OPEN);
      },
    );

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
        .emitWithAck('closeChat', { closingSummary: '  Resolved  ' });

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

      expect(response.body.data).toMatchObject({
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
