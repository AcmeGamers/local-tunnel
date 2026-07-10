/**
 * Fixed-window rate limiter keyed by an arbitrary string (IP, tunnel ID, ...).
 * Precision is "good enough" for abuse prevention, not billing-grade accuracy.
 */
export class RateLimiter {
  private readonly windowMs: number;
  private readonly maxEvents: number;
  private readonly windowStart = new Map<string, number>();
  private readonly windowCount = new Map<string, number>();

  constructor(maxEvents: number, windowMs: number) {
    this.maxEvents = maxEvents;
    this.windowMs = windowMs;
  }

  allow(key: string): boolean {
    const now = Date.now();
    const start = this.windowStart.get(key);

    if (start === undefined || now - start >= this.windowMs) {
      this.windowStart.set(key, now);
      this.windowCount.set(key, 1);
      return true;
    }

    const count = (this.windowCount.get(key) ?? 0) + 1;
    this.windowCount.set(key, count);
    return count <= this.maxEvents;
  }

  /** Periodically call to stop the maps from growing unbounded under many distinct keys. */
  sweep(): void {
    const now = Date.now();
    for (const [key, start] of this.windowStart) {
      if (now - start >= this.windowMs) {
        this.windowStart.delete(key);
        this.windowCount.delete(key);
      }
    }
  }
}
