import assert from 'node:assert/strict';
import { type PressGate, pressGateFor } from '../../src/browser/press-gate.ts';
import type { ActResult } from '../../src/browser/types.ts';
import type { XDesk } from './x-desk.ts';

export const COMPOSE = 'https://x.com/compose/post';
/** As X names a post that was made then. */
export const idFrom = (at: number): string => String(BigInt(at - 1_288_834_974_657) << 22n);

/** The tool `browser` on X's website, as far as the one claim before a press is concerned. No Chrome is needed for it. */
export class Website {
  readonly #d: XDesk['d'];
  #n = 0;
  constructor({ d }: Pick<XDesk, 'd'>) {
    this.#d = d;
  }
  gate(): PressGate {
    return pressGateFor(COMPOSE) ?? assert.fail('nobody watches X’s website');
  }
  /** Something is typed there, and then "Post" is about to be pressed. Gives the id of the press, once it is let through. */
  press(
    text: string,
    { url = COMPOSE, tab = `tab-${this.#n}` }: { url?: string; tab?: string } = {},
  ): string {
    this.#n += 1;
    const actionId = `press-${this.#n}`;
    const [run] = this.#d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1');
    const at = { runId: String(run?.['id']), tab, url, fields: [], isHarmless: false };
    const gate = this.gate();
    const typed = { text, replace: false, field: 'Post text', stepId: actionId };
    for (let n = 0; n < 2; n += 1) gate.before({ ...at, actionId: undefined, typed });
    for (let n = 0; n < 2; n += 1) gate.before({ ...at, actionId });
    return actionId;
  }
  /** What is asked of X itself before "Post" is pressed. */
  async look(text: string, url = COMPOSE): Promise<void> {
    const [run] = this.#d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1');
    const at = { runId: String(run?.['id']), tab: 'look', url, isHarmless: false };
    await this.gate().look?.({ ...at, actionId: 'look', control: 'Post', fields: [text] });
  }
  /** What the page showed after it. */
  after(actionId: string, done: Partial<ActResult> = {}, outline = ''): unknown {
    const at = { outcome: 'done', url: COMPOSE, title: 'X', ...done } as const;
    return this.gate().after(actionId, COMPOSE, at, outline);
  }
  /** The owner says of the press what became of it. */
  settle(actionId: string, state: 'confirmed' | 'failed'): void {
    const gate = this.gate();
    this.#d.store.tx((t) => {
      gate.follow(t, actionId, 'unconfirmed', state);
    });
  }
}
