export class SlidingWindowRateLimiter {
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  // `history` is the caller's own timestamp list (e.g. per socket); it is
  // pruned and appended in place. Rejected attempts are not recorded.
  tryConsume(history: number[]): boolean {
    const now = this.now();
    while (history.length && history[0] <= now - this.windowMs) {
      history.shift();
    }

    if (history.length >= this.limit) {
      return false;
    }

    history.push(now);
    return true;
  }
}
