import { INestApplication, HttpStatus } from '@nestjs/common';
import * as request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service';
import { UserRole, ChatRoomStatus, OrderStatus } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { API, cleanDatabase as wipe, createTestApp } from './support';
import { createOrPromoteAdmin } from '../src/auth/admin-accounts';

// Test data interfaces for better type safety
interface TestUser {
  id: string;
  token: string;
  email: string;
  role: UserRole;
}

interface TestData {
  users: {
    regular: TestUser;
    regular2: TestUser;
    admin: TestUser;
  };
  orders: {
    [key: string]: string;
  };
  chatRooms: {
    [key: string]: string;
  };
}

describe('E2E Tests', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let testData: TestData;

  const createTestUser = async (
    email: string,
    role: UserRole,
    name: string,
  ): Promise<TestUser> => {
    const user = await prisma.user.create({
      data: {
        email,
        password: 'hashedPassword123',
        role,
        name,
      },
    });

    const token = jwtService.sign(
      { sub: user.id, role },
      { secret: process.env.JWT_ACCESS_SECRET },
    );

    return {
      id: user.id,
      token,
      email,
      role,
    };
  };

  const cleanDatabase = () => wipe(prisma);

  beforeAll(async () => {
    ({ app, prisma, jwt: jwtService } = await createTestApp());

    // Clean database before tests
    await cleanDatabase();

    // Initialize test data
    testData = {
      users: {
        regular: await createTestUser(
          'test@example.com',
          UserRole.USER,
          'Test User',
        ),
        regular2: await createTestUser(
          'elon@example.com',
          UserRole.USER,
          'Test User 2',
        ),
        admin: await createTestUser(
          'admin@example.com',
          UserRole.ADMIN,
          'Test Admin',
        ),
      },
      orders: {},
      chatRooms: {},
    };
  });

  afterAll(async () => {
    await cleanDatabase();
    await app.close();
  });

  describe('Auth Flow', () => {
    const authEndpoint = `${API}/auth`;

    it('should register a new user', async () => {
      const response = await request(app.getHttpServer())
        .post(`${authEndpoint}/signup`)
        .send({
          email: 'newuser@example.com',
          password: 'password123',
          name: 'New User',
          role: UserRole.USER,
        })
        .expect(HttpStatus.CREATED);

      expect(response.body.data).toMatchObject({
        accessToken: expect.any(String),
        refreshToken: expect.any(String),
      });
    });

    it('refuses to sign up as an admin', async () => {
      const response = await request(app.getHttpServer())
        .post(`${authEndpoint}/signup`)
        .send({
          email: 'wannabe-admin@example.com',
          password: 'password123',
          name: 'Wannabe',
          role: UserRole.ADMIN,
        })
        .expect(HttpStatus.BAD_REQUEST);

      expect(response.body).toMatchObject({
        status: 'failed',
        message: 'Validation failed',
      });
      expect(response.body.data.errors).toEqual([
        expect.stringContaining('Only USER accounts can sign up'),
      ]);
      expect(
        await prisma.user.findUnique({
          where: { email: 'wannabe-admin@example.com' },
        }),
      ).toBeNull();
    });

    it('signs up as a USER when no role is given', async () => {
      const {
        body: { data: body },
      } = await request(app.getHttpServer())
        .post(`${authEndpoint}/signup`)
        .send({
          email: 'no-role@example.com',
          password: 'password123',
          name: 'No Role',
        })
        .expect(HttpStatus.CREATED);

      expect(jwtService.decode(body.accessToken).role).toBe(UserRole.USER);
    });

    it('should sign in user', async () => {
      const response = await request(app.getHttpServer())
        .post(`${authEndpoint}/signin`)
        .send({
          email: 'newuser@example.com',
          password: 'password123',
        })
        .expect(HttpStatus.CREATED);

      expect(response.body.data).toMatchObject({
        accessToken: expect.any(String),
        refreshToken: expect.any(String),
      });
    });

    it('logs out the signed-in user and revokes their refresh token', async () => {
      const {
        body: { data: body },
      } = await request(app.getHttpServer())
        .post(`${authEndpoint}/signin`)
        .send({ email: 'newuser@example.com', password: 'password123' })
        .expect(HttpStatus.CREATED);

      await request(app.getHttpServer())
        .post(`${authEndpoint}/logout`)
        .set('Authorization', `Bearer ${body.accessToken}`)
        .expect(HttpStatus.OK);

      const user = await prisma.user.findUnique({
        where: { email: 'newuser@example.com' },
      });
      expect(user.refreshToken).toBeNull();
    });

    it('rejects logout without an access token', () => {
      return request(app.getHttpServer())
        .post(`${authEndpoint}/logout`)
        .expect(HttpStatus.UNAUTHORIZED);
    });

    it('should get current user', async () => {
      const response = await request(app.getHttpServer())
        .get(`${authEndpoint}/me`)
        .set('Authorization', `Bearer ${testData.users.regular.token}`)
        .expect(HttpStatus.OK);

      expect(response.body.data).toMatchObject({
        id: testData.users.regular.id,
        email: testData.users.regular.email,
      });
    });
  });

  describe('Token refresh', () => {
    const authEndpoint = `${API}/auth`;
    let email = 0;

    const signUp = async () => {
      const {
        body: { data: body },
      } = await request(app.getHttpServer())
        .post(`${authEndpoint}/signup`)
        .send({
          email: `refresh-${++email}@example.com`,
          password: 'password123',
          name: 'Refresh User',
          role: UserRole.USER,
        })
        .expect(HttpStatus.CREATED);
      return body as { accessToken: string; refreshToken: string };
    };

    const refresh = (body: object) =>
      request(app.getHttpServer()).post(`${authEndpoint}/refresh`).send(body);

    it('issues new tokens for the refresh token alone, without an access token', async () => {
      const { refreshToken } = await signUp();

      const {
        body: { data: body },
      } = await refresh({ refreshToken }).expect(HttpStatus.CREATED);

      expect(body).toMatchObject({
        accessToken: expect.any(String),
        refreshToken: expect.any(String),
      });
      await request(app.getHttpServer())
        .get(`${authEndpoint}/me`)
        .set('Authorization', `Bearer ${body.accessToken}`)
        .expect(HttpStatus.OK);
    });

    it('issues access tokens for 15 minutes and refresh tokens for 7 days', async () => {
      const lifetime = (token: string) => {
        const { iat, exp } = jwtService.decode(token);
        return exp - iat;
      };
      const signedUp = await signUp();
      const {
        body: { data: refreshed },
      } = await refresh({
        refreshToken: signedUp.refreshToken,
      }).expect(HttpStatus.CREATED);

      expect(lifetime(signedUp.accessToken)).toBe(15 * 60);
      expect(lifetime(refreshed.accessToken)).toBe(15 * 60);
      expect(lifetime(signedUp.refreshToken)).toBe(7 * 24 * 60 * 60);
      expect(lifetime(refreshed.refreshToken)).toBe(7 * 24 * 60 * 60);
    });

    it('rejects a refresh token once it has been rotated out', async () => {
      const { refreshToken: first } = await signUp();
      const {
        body: { data: body },
      } = await refresh({ refreshToken: first }).expect(HttpStatus.CREATED);

      await refresh({ refreshToken: first }).expect(HttpStatus.UNAUTHORIZED);
      await refresh({ refreshToken: body.refreshToken }).expect(
        HttpStatus.CREATED,
      );
    });

    it('rejects an access token sent as the refresh token', async () => {
      const { accessToken } = await signUp();

      await refresh({ refreshToken: accessToken }).expect(
        HttpStatus.UNAUTHORIZED,
      );
    });

    it('rejects a request without a refresh token', async () => {
      await refresh({}).expect(HttpStatus.UNAUTHORIZED);
    });

    it('rejects the refresh token after logout', async () => {
      const { accessToken, refreshToken } = await signUp();
      await request(app.getHttpServer())
        .post(`${authEndpoint}/logout`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(HttpStatus.OK);

      await refresh({ refreshToken }).expect(HttpStatus.UNAUTHORIZED);
    });
  });

  describe('Orders Flow', () => {
    const ordersEndpoint = `${API}/orders`;

    const createTestOrder = async (token: string) => {
      const response = await request(app.getHttpServer())
        .post(ordersEndpoint)
        .set('Authorization', `Bearer ${token}`)
        .send({
          description: 'Test Order Description',
          specifications: { type: 'test', color: 'blue' },
          quantity: 1,
          metadata: { notes: 'test notes' },
        })
        .expect(HttpStatus.CREATED);

      return response.body.data.id;
    };

    it('should create multiple orders', async () => {
      const orderIds = await Promise.all([
        createTestOrder(testData.users.regular.token),
        createTestOrder(testData.users.regular.token),
        createTestOrder(testData.users.regular.token),
      ]);

      [testData.orders.first, testData.orders.second, testData.orders.third] =
        orderIds;

      const response = await request(app.getHttpServer())
        .get(`${ordersEndpoint}/${testData.orders.first}`)
        .set('Authorization', `Bearer ${testData.users.regular.token}`)
        .expect(HttpStatus.OK);

      expect(response.body.data).toMatchObject({
        description: 'Test Order Description',
        status: OrderStatus.REVIEW,
      });
    });

    it('should get all orders (admin)', async () => {
      const response = await request(app.getHttpServer())
        .get(ordersEndpoint)
        .set('Authorization', `Bearer ${testData.users.admin.token}`)
        .expect(HttpStatus.OK);

      expect(Array.isArray(response.body.data)).toBeTruthy();
      expect(response.body.data.length).toBeGreaterThan(0);
    });

    it('should get user orders', async () => {
      const response = await request(app.getHttpServer())
        .get(ordersEndpoint)
        .set('Authorization', `Bearer ${testData.users.regular.token}`)
        .expect(HttpStatus.OK);

      expect(Array.isArray(response.body.data)).toBeTruthy();
      expect(
        response.body.data.every(
          (order) => order.userId === testData.users.regular.id,
        ),
      ).toBeTruthy();
    });

    it('should throw 404 for non-existent order', () => {
      return request(app.getHttpServer())
        .get(`${ordersEndpoint}/non-existent-id`)
        .set('Authorization', `Bearer ${testData.users.regular.token}`)
        .expect(HttpStatus.NOT_FOUND);
    });

    it('should complete order process (admin)', async () => {
      // Update order to processing
      await prisma.order.update({
        where: { id: testData.orders.first },
        data: { status: OrderStatus.PROCESSING },
      });

      // Get and close associated chat room
      const chatRoom = await prisma.chatRoom.findUnique({
        where: { orderId: testData.orders.first },
      });
      testData.chatRooms.first = chatRoom.id;

      await prisma.chatRoom.update({
        where: { id: chatRoom.id },
        data: { status: ChatRoomStatus.CLOSED },
      });

      // Complete order
      const response = await request(app.getHttpServer())
        .patch(`${ordersEndpoint}/${testData.orders.first}/status`)
        .set('Authorization', `Bearer ${testData.users.admin.token}`)
        .send({ status: OrderStatus.COMPLETED })
        .expect(HttpStatus.OK);

      expect(response.body.data).toHaveProperty(
        'status',
        OrderStatus.COMPLETED,
      );
    });
  });

  describe('ChatRooms Flow', () => {
    const chatRoomsEndpoint = `${API}/chatrooms`;

    beforeAll(async () => {
      const chatRoom2 = await prisma.chatRoom.findUnique({
        where: { orderId: testData.orders.second },
      });
      testData.chatRooms.second = chatRoom2.id;
    });

    it('should get all chat rooms (admin)', async () => {
      const response = await request(app.getHttpServer())
        .get(chatRoomsEndpoint)
        .set('Authorization', `Bearer ${testData.users.admin.token}`)
        .expect(HttpStatus.OK);

      expect(Array.isArray(response.body.data)).toBeTruthy();
      expect(response.body.data.length).toBeGreaterThan(0);
    });

    it('should throw 404 for non-existent chat room', () => {
      return request(app.getHttpServer())
        .get(`${chatRoomsEndpoint}/non-existent-id`)
        .set('Authorization', `Bearer ${testData.users.regular.token}`)
        .expect(HttpStatus.NOT_FOUND);
    });

    it("lets the room's customer read it by ID", async () => {
      const response = await request(app.getHttpServer())
        .get(`${chatRoomsEndpoint}/${testData.chatRooms.second}`)
        .set('Authorization', `Bearer ${testData.users.regular.token}`)
        .expect(HttpStatus.OK);

      expect(response.body.data).toMatchObject({
        id: testData.chatRooms.second,
        orderId: testData.orders.second,
      });
    });

    it('lets an admin read a room by ID', () => {
      return request(app.getHttpServer())
        .get(`${chatRoomsEndpoint}/${testData.chatRooms.second}`)
        .set('Authorization', `Bearer ${testData.users.admin.token}`)
        .expect(HttpStatus.OK);
    });

    it('forbids another user from reading a room by ID', () => {
      return request(app.getHttpServer())
        .get(`${chatRoomsEndpoint}/${testData.chatRooms.second}`)
        .set('Authorization', `Bearer ${testData.users.regular2.token}`)
        .expect(HttpStatus.FORBIDDEN);
    });

    it('should get chat room by order ID', async () => {
      const response = await request(app.getHttpServer())
        .get(`${chatRoomsEndpoint}/order/${testData.orders.second}`)
        .set('Authorization', `Bearer ${testData.users.regular.token}`)
        .expect(HttpStatus.OK);

      expect(response.body.data).toMatchObject({
        orderId: testData.orders.second,
        status: ChatRoomStatus.OPEN,
      });
    });

    it('should forbid access to unauthorized users', () => {
      return request(app.getHttpServer())
        .get(`${chatRoomsEndpoint}/order/${testData.orders.second}`)
        .set('Authorization', `Bearer ${testData.users.regular2.token}`)
        .expect(HttpStatus.FORBIDDEN);
    });

    it('should require closing summary when closing chat room', () => {
      return request(app.getHttpServer())
        .patch(`${chatRoomsEndpoint}/${testData.chatRooms.second}/status`)
        .set('Authorization', `Bearer ${testData.users.admin.token}`)
        .send({})
        .expect(HttpStatus.BAD_REQUEST);
    });

    it('should close chat room (admin)', async () => {
      const response = await request(app.getHttpServer())
        .patch(`${chatRoomsEndpoint}/${testData.chatRooms.second}/status`)
        .set('Authorization', `Bearer ${testData.users.admin.token}`)
        .send({
          closingSummary: '  Chat completed successfully  ',
        })
        .expect(HttpStatus.OK);

      expect(response.body.data).toMatchObject({
        status: ChatRoomStatus.CLOSED,
        closingSummary: 'Chat completed successfully',
      });
    });
  });

  // Last: the admins created here would take new orders from testData's admin.
  describe('Admin accounts', () => {
    const signIn = async (email: string) => {
      const {
        body: { data: body },
      } = await request(app.getHttpServer())
        .post(`${API}/auth/signin`)
        .send({ email, password: 'password123' })
        .expect(HttpStatus.CREATED);
      return body.accessToken as string;
    };

    const listRooms = (token: string) =>
      request(app.getHttpServer())
        .get(`${API}/chatrooms`)
        .set('Authorization', `Bearer ${token}`);

    it('creates an admin who can use admin endpoints', async () => {
      const { outcome } = await createOrPromoteAdmin(prisma, {
        email: 'created-admin@example.com',
        name: 'Created Admin',
        password: 'password123',
      });

      expect(outcome).toBe('created');
      await listRooms(await signIn('created-admin@example.com')).expect(
        HttpStatus.OK,
      );
    });

    it('promotes a signed-up user, who gets admin access after signing in again', async () => {
      await request(app.getHttpServer())
        .post(`${API}/auth/signup`)
        .send({
          email: 'promoted@example.com',
          password: 'password123',
          name: 'Promoted',
        })
        .expect(HttpStatus.CREATED);
      await listRooms(await signIn('promoted@example.com')).expect(
        HttpStatus.FORBIDDEN,
      );

      const { outcome } = await createOrPromoteAdmin(prisma, {
        email: 'promoted@example.com',
      });

      expect(outcome).toBe('promoted');
      await listRooms(await signIn('promoted@example.com')).expect(
        HttpStatus.OK,
      );
    });
  });
});
