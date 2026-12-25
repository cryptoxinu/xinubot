import { EffectNotApplied, type LookedUp } from '../../src/engine/types.ts';
import type { Receipt } from '../../src/engine/types.ts';

/** An outside that counts. The effect happens in every mode but `refuse`; the modes differ in what the caller hears. */
export type Mode = 'ok' | 'hang' | 'lose' | 'refuse';

export class Counting {
  mode: Mode = 'ok';
  /** Off: nobody can find out what became of an effect. */
  canLook = true;
  looks = 0;
  /** One entry for each effect, with its key. */
  readonly done: { key: string; text: string }[] = [];
  /** Set to hold every call after its effect until it settles. */
  gate: Promise<void> | null = null;
  /** Set for a service that answers by itself, and hears when its call is cut. */
  listens: ((signal: AbortSignal) => Promise<Receipt>) | null = null;

  async effect(key: string, text: string, at: number, signal?: AbortSignal): Promise<Receipt> {
    if (this.listens !== null && signal !== undefined) return this.listens(signal);
    if (this.mode === 'refuse') throw new EffectNotApplied();
    this.done.push({ key, text });
    if (this.gate !== null) await this.gate;
    if (this.mode === 'hang') return new Promise(() => undefined);
    if (this.mode === 'lose') throw Object.assign(new Error('gone'), { code: 'ECONNRESET' });
    return { level: 'submitted', ref: { n: this.done.length }, at };
  }

  look(key: string): Promise<LookedUp> {
    this.looks += 1;
    if (!this.canLook) return Promise.resolve('unknown');
    return Promise.resolve(this.done.some((d) => d.key === key) ? 'applied' : 'not_applied');
  }

  texts(): string[] {
    return this.done.map((d) => d.text);
  }
}
