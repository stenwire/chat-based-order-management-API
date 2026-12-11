import * as request from 'supertest';
import { API, createTestApp, TestContext } from './support';

describe('AppController (e2e)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it(`${API} (GET) requires authentication`, () => {
    return request(ctx.app.getHttpServer())
      .get(API)
      .expect(401)
      .expect({ status: 'failed', message: 'Unauthorized', data: null });
  });
});
