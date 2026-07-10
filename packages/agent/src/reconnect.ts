const DEFAULT_SEQUENCE_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

export class ReconnectBackoff {
  private readonly sequence: number[];
  private index = 0;

  constructor(fixedDelayMs?: number) {
    this.sequence = fixedDelayMs ? [fixedDelayMs] : DEFAULT_SEQUENCE_MS;
  }

  next(): number {
    const delay = this.sequence[Math.min(this.index, this.sequence.length - 1)]!;
    this.index += 1;
    return delay;
  }

  reset(): void {
    this.index = 0;
  }
}
