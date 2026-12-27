/** What the session of a plan's program hands to the runtime that drives it, in its order. */
import type { SdkMessage, SdkResultMessage } from '../claude-plan/transport.ts';

/** What the program has told and nobody has read yet. */
export class Frames {
  readonly #items: SdkMessage[] = [];
  #wake: (() => void) | null = null;
  #end: { why: Error | null } | null = null;
  push(m: SdkMessage): void {
    if (this.#end !== null) return;
    this.#items.push(m);
    this.#wake?.();
  }
  end(why: Error | null): void {
    this.#end ??= { why };
    this.#wake?.();
  }
  /** This one comes next and nothing after it. What was still waiting to be read is dropped. */
  last(m: SdkMessage): void {
    if (this.#end !== null) return;
    this.#items.splice(0, Infinity, m);
    this.end(null);
  }
  /** Null: nothing more comes. */
  async next(): Promise<SdkMessage | null> {
    for (;;) {
      const m = this.#items.shift();
      if (m !== undefined) return m;
      if (this.#end !== null) {
        if (this.#end.why !== null) throw this.#end.why;
        return null;
      }
      await new Promise<void>((r) => (this.#wake = r));
      this.#wake = null;
    }
  }
}

export const result = (o: Partial<SdkResultMessage>): SdkResultMessage => ({
  type: 'result',
  subtype: 'success',
  ...o,
});
export const failedFrame = (
  error: NonNullable<Extract<SdkMessage, { type: 'assistant' }>['error']>,
): SdkMessage => ({
  ...{ type: 'assistant', message: { content: [] } },
  error,
});
