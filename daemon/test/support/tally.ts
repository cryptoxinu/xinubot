/** What went wrong while connections were dropped on purpose, sorted by whether it had to. */
export class Tally {
  /** Ended by a drop of the same device while it was under way. */
  drops = 0;
  /** Never reached the daemon although nobody had dropped anything, by phase and code. */
  readonly connects = new Map<string, number>();
  /** What must not happen: a refusal, or a connection that broke by itself. */
  readonly unexpected: string[] = [];

  /** `dropped`: how often the device has dropped its connection until now. */
  async watch(phase: string, dropped: () => number, work: () => Promise<unknown>): Promise<void> {
    const before = dropped();
    try {
      await work();
    } catch (e) {
      const { code = '', syscall = '', message } = e as Error & { code?: string; syscall?: string };
      if (/^E[A-Z]/.test(code) && dropped() !== before) this.drops++;
      else if (syscall === 'connect' || code === 'ETIMEDOUT') {
        const key = `${phase} ${code}`;
        this.connects.set(key, (this.connects.get(key) ?? 0) + 1);
      } else this.unexpected.push(`${phase}: ${code} ${message}`);
    }
  }

  words(): string {
    const failed = [...this.connects].map(([k, n]) => `${n} x ${k}`).join(', ');
    return `${this.drops} requests cut by a drop, connects that failed: ${failed || 'none'}`;
  }
}
