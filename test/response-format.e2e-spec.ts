import { OrderStatus, UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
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

describe('REST response format (e2e)', () => {
  let ctx: TestContext;
  let user: TestUser;
  const http = () => request(ctx.app.getHttpServer());

  beforeAll(async () => {
    ctx = await createTestApp();
    await cleanDatabase(ctx.prisma);
    user = await createUser(ctx, UserRole.USER);
    await createUser(ctx, UserRole.ADMIN);
  });

  afterAll(async () => {
    await cleanDatabase(ctx.prisma);
    await ctx.app.close();
  });

  describe('successes', () => {
    it('wraps a created resource', async () => {
      const { body } = await http()
        .post(`${API}/orders`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ description: 'Desk', specifications: {}, quantity: 1 })
        .expect(201);

      expect(body).toEqual({
        status: 'success',
        message: 'Order created',
        data: expect.objectContaining({ status: OrderStatus.REVIEW }),
      });
    });

    it('wraps a list', async () => {
      const { body } = await http()
        .get(`${API}/orders`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);

      expect(body).toEqual({
        status: 'success',
        message: 'Orders retrieved',
        data: expect.any(Array),
      });
    });

    it('returns null data when there is nothing to return', async () => {
      const { body } = await http()
        .post(`${API}/auth/logout`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);

      expect(body).toEqual({
        status: 'success',
        message: 'Logged out',
        data: null,
      });
    });
  });

  describe('token endpoints, which keep their original format', () => {
    const post = (route: string, body: string | object) =>
      http()
        .post(`${API}/auth/${route}`)
        .set('Content-Type', 'application/json')
        .send(body);
    const signIn = (body: string | object) => post('signin', body);
    const tokens = {
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    };
    let refreshToken: string;

    beforeAll(async () => {
      const { body } = await post('signup', {
        email: 'signin-format@example.com',
        password: 'password123',
        name: 'Format',
      }).expect(201);
      refreshToken = body.refreshToken;
    });

    it('returns the sign-up tokens unwrapped', async () => {
      const { body } = await post('signup', {
        email: `${randomUUID()}@example.com`,
        password: 'password123',
        name: 'New',
      }).expect(201);

      expect(body).toEqual(tokens);
    });

    it("returns Nest's error body for a duplicate sign-up", async () => {
      const { body } = await post('signup', {
        email: user.email,
        password: 'password123',
        name: 'Again',
      }).expect(409);

      expect(body).toEqual({
        statusCode: 409,
        message: 'Email already exists',
        error: 'Conflict',
      });
    });

    it("returns Nest's error body for invalid sign-up fields", async () => {
      const { body } = await post('signup', { email: 'x' }).expect(400);

      expect(body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
      expect(body.message).toEqual(
        expect.arrayContaining(['email must be an email']),
      );
    });

    it('returns the refreshed tokens unwrapped', async () => {
      const { body } = await post('refresh', { refreshToken }).expect(201);

      expect(body).toEqual(tokens);
    });

    it("returns Nest's error body for a bad refresh token", async () => {
      const { body } = await post('refresh', {
        refreshToken: 'not-a-token',
      }).expect(401);

      expect(body).toEqual({ statusCode: 401, message: 'Unauthorized' });
    });

    it('returns the sign-in tokens unwrapped', async () => {
      const { body } = await signIn({
        email: 'signin-format@example.com',
        password: 'password123',
      }).expect(201);

      expect(body).toEqual(tokens);
    });

    it("returns Nest's error body for a wrong password", async () => {
      const { body } = await signIn({
        email: 'signin-format@example.com',
        password: 'wrong-password',
      }).expect(401);

      expect(body).toEqual({
        statusCode: 401,
        message: 'Invalid credentials',
        error: 'Unauthorized',
      });
    });

    it("returns Nest's error body for invalid fields", async () => {
      const { body } = await signIn({ email: 'not-an-email' }).expect(400);

      expect(body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
      expect(body.message).toEqual(
        expect.arrayContaining(['email must be an email']),
      );
    });

    it("returns Nest's error body for malformed JSON", async () => {
      const { body } = await signIn('{"email":').expect(400);

      expect(body).toEqual({
        statusCode: 400,
        message: expect.any(String),
        error: 'Bad Request',
      });
    });
  });

  describe('errors', () => {
    it('lists validation errors in data.errors', async () => {
      const { body } = await http()
        .post(`${API}/orders`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ description: 'Desk', specifications: {}, quantity: 0 })
        .expect(400);

      expect(body).toEqual({
        status: 'failed',
        message: 'Validation failed',
        data: { errors: ['quantity must not be less than 1'] },
      });
    });

    it('reports a missing token', async () => {
      const { body } = await http().get(`${API}/orders`).expect(401);

      expect(body).toEqual({
        status: 'failed',
        message: 'Unauthorized',
        data: null,
      });
    });

    it('reports a missing resource', async () => {
      const id = randomUUID();
      const { body } = await http()
        .get(`${API}/orders/${id}`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(404);

      expect(body).toEqual({
        status: 'failed',
        message: `Order ${id} not found`,
        data: null,
      });
    });

    it('reports a conflict with its details in data', async () => {
      const order = await createOrder(ctx, user);
      await ctx.prisma.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.PROCESSING },
      });

      const { body } = await http()
        .delete(`${API}/orders/${order.id}`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(409);

      expect(body).toEqual({
        status: 'failed',
        message: 'Only orders in REVIEW can be deleted',
        data: { currentStatus: OrderStatus.PROCESSING },
      });
    });

    it('reports an unknown route', async () => {
      const { body } = await http().get(`${API}/nope`).expect(404);

      expect(body).toEqual({
        status: 'failed',
        message: `Cannot GET /${API.replace(/^\//, '')}/nope`,
        data: null,
      });
    });

    it('reports malformed JSON as a request error', async () => {
      const { body } = await http()
        .post(`${API}/orders`)
        .set('Authorization', `Bearer ${user.token}`)
        .set('Content-Type', 'application/json')
        .send('{"description":')
        .expect(400);

      expect(body).toMatchObject({ status: 'failed', data: null });
      expect(body.message).toEqual(expect.any(String));
    });
  });
});
