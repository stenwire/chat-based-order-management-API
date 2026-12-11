import { UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import {
  API,
  cleanDatabase,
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
  });

  afterAll(async () => {
    await cleanDatabase(ctx.prisma);
    await ctx.app.close();
  });

  describe('successes', () => {
    it('wraps a created resource', async () => {
      const { body } = await http()
        .post(`${API}/auth/signup`)
        .send({
          email: `${randomUUID()}@example.com`,
          password: 'password123',
          name: 'New',
        })
        .expect(201);

      expect(body).toEqual({
        status: 'success',
        message: 'Account created',
        data: {
          accessToken: expect.any(String),
          refreshToken: expect.any(String),
        },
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
        data: [],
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

  describe('sign-in, which keeps its original format', () => {
    const signIn = (body: string | object) =>
      http()
        .post(`${API}/auth/signin`)
        .set('Content-Type', 'application/json')
        .send(body);

    beforeAll(async () => {
      await http()
        .post(`${API}/auth/signup`)
        .send({
          email: 'signin-format@example.com',
          password: 'password123',
          name: 'Format',
        })
        .expect(201);
    });

    it('returns the tokens unwrapped', async () => {
      const { body } = await signIn({
        email: 'signin-format@example.com',
        password: 'password123',
      }).expect(201);

      expect(body).toEqual({
        accessToken: expect.any(String),
        refreshToken: expect.any(String),
      });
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

    it('reports a conflict', async () => {
      const { body } = await http()
        .post(`${API}/auth/signup`)
        .send({ email: user.email, password: 'password123', name: 'Again' })
        .expect(409);

      expect(body).toEqual({
        status: 'failed',
        message: 'Email already exists',
        data: null,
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
        .post(`${API}/auth/signup`)
        .set('Content-Type', 'application/json')
        .send('{"email":')
        .expect(400);

      expect(body).toMatchObject({ status: 'failed', data: null });
      expect(body.message).toEqual(expect.any(String));
    });
  });
});
