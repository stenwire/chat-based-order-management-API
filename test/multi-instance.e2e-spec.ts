import { UserRole } from '@prisma/client';
import { Socket } from 'socket.io-client';
import {
  cleanDatabase,
  connectChat,
  createOrder,
  createTestApp,
  createUser,
  TestContext,
  TestUser,
  waitForDisconnect,
} from './support';

// Two independent Nest apps (separate HTTP and Socket.IO servers) that share
// only Postgres and Redis, like two containers behind a load balancer.
const describeWithRedis = process.env.REDIS_URL ? describe : describe.skip;

describeWithRedis('Chat across two API instances (e2e)', () => {
  let first: TestContext;
  let second: TestContext;
  let owner: TestUser;
  let admin: TestUser;
  let orderId: string;
  const sockets: Socket[] = [];

  const join = async (instance: TestContext, user: TestUser) => {
    const { socket, error } = await connectChat(instance.baseUrl, {
      orderId,
      token: user.token,
    });
    sockets.push(socket);
    expect(error).toBeUndefined();
    return socket;
  };

  const nextEvent = <T>(socket: Socket, event: string) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`No ${event} within 3s`)),
        3000,
      );
      socket.once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  beforeAll(async () => {
    first = await createTestApp();
    second = await createTestApp();
    expect(first.baseUrl).not.toBe(second.baseUrl);

    await cleanDatabase(first.prisma);
    owner = await createUser(first, UserRole.USER, 'Owner');
    admin = await createUser(first, UserRole.ADMIN, 'Admin');
    orderId = (await createOrder(first, owner)).id;
  });

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
  });

  afterAll(async () => {
    await cleanDatabase(first.prisma);
    await second.app.close();
    await first.app.close();
  });

  it('delivers messages both ways between clients on different instances', async () => {
    const ownerSocket = await join(first, owner);
    const adminSocket = await join(second, admin);

    const atAdmin = nextEvent<{ content: string; userId: string }>(
      adminSocket,
      'message',
    );
    await ownerSocket.timeout(2000).emitWithAck('message', {
      content: 'Hello from instance one',
      clientMessageId: 'from-one',
    });
    expect(await atAdmin).toMatchObject({
      content: 'Hello from instance one',
      userId: owner.id,
    });

    const atOwner = nextEvent<{ content: string; userId: string }>(
      ownerSocket,
      'message',
    );
    await adminSocket.timeout(2000).emitWithAck('message', {
      content: 'Reply from instance two',
      clientMessageId: 'from-two',
    });
    expect(await atOwner).toMatchObject({
      content: 'Reply from instance two',
      userId: admin.id,
    });
  });

  it('closing the chat on one instance notifies and disconnects clients on the other', async () => {
    const ownerSocket = await join(first, owner);
    const adminSocket = await join(second, admin);
    const closed = nextEvent(ownerSocket, 'chatClosed');
    const ownerGone = waitForDisconnect(ownerSocket);

    const ack = await adminSocket
      .timeout(2000)
      .emitWithAck('closeChat', { closingSummary: 'Done' });

    expect(ack).toEqual({ success: true });
    expect(await closed).toEqual({ orderId, closingSummary: 'Done' });
    await ownerGone;
  });
});
