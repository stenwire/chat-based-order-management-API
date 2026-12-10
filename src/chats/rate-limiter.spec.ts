import { SlidingWindowRateLimiter } from './rate-limiter';

describe('SlidingWindowRateLimiter', () => {
  let now: number;
  const limiter = new SlidingWindowRateLimiter(3, 1000, () => now);

  beforeEach(() => {
    now = 10_000;
  });

  it('allows up to the limit within the window, then refuses', () => {
    const history: number[] = [];

    expect([1, 2, 3, 4].map(() => limiter.tryConsume(history))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(history).toHaveLength(3);
  });

  it('allows again once the oldest entry leaves the window', () => {
    const history: number[] = [];
    [0, 1, 2].forEach(() => limiter.tryConsume(history));

    now += 999;
    expect(limiter.tryConsume(history)).toBe(false);

    now += 1;
    expect(limiter.tryConsume(history)).toBe(true);
  });

  it('keeps separate histories independent', () => {
    const a: number[] = [];
    const b: number[] = [];
    [0, 1, 2].forEach(() => limiter.tryConsume(a));

    expect(limiter.tryConsume(a)).toBe(false);
    expect(limiter.tryConsume(b)).toBe(true);
  });
});
