import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { ResponseEnvelopeInterceptor } from './response-envelope.interceptor';
import { DEFAULT_SUCCESS_MESSAGE, RESPONSE_MESSAGE } from './response-envelope';

describe('ResponseEnvelopeInterceptor', () => {
  const interceptor = new ResponseEnvelopeInterceptor(new Reflector());

  const handler = (message?: string) => {
    const fn = () => undefined;
    if (message) {
      Reflect.defineMetadata(RESPONSE_MESSAGE, message, fn);
    }
    return fn;
  };

  const context = (
    type: string,
    fn = handler(),
    request = { method: 'GET', path: '/api/v1/orders' },
  ) =>
    ({
      getType: () => type,
      getHandler: () => fn,
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => request }),
    }) as unknown as ExecutionContext;

  const run = (ctx: ExecutionContext, value: unknown) =>
    lastValueFrom(
      interceptor.intercept(ctx, { handle: () => of(value) } as CallHandler),
    );

  it("wraps a REST result with the route's message", async () => {
    await expect(
      run(context('http', handler('Order created')), { id: 'o1' }),
    ).resolves.toEqual({
      status: 'success',
      message: 'Order created',
      data: { id: 'o1' },
    });
  });

  it('falls back to a default message', async () => {
    await expect(run(context('http'), [1])).resolves.toEqual({
      status: 'success',
      message: DEFAULT_SUCCESS_MESSAGE,
      data: [1],
    });
  });

  it('returns null data for a handler that returns nothing', async () => {
    await expect(run(context('http'), undefined)).resolves.toMatchObject({
      data: null,
    });
  });

  it('leaves the sign-in response in its original format', async () => {
    const tokens = { accessToken: 'a', refreshToken: 'r' };
    const signIn = { method: 'POST', path: '/api/v1/auth/signin/' };

    await expect(run(context('http', handler(), signIn), tokens)).resolves.toBe(
      tokens,
    );
  });

  it('leaves socket acks untouched', async () => {
    const ack = { success: true };
    await expect(run(context('ws'), ack)).resolves.toBe(ack);
  });
});
