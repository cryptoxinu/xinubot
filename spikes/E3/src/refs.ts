import { randomUUID } from 'node:crypto';
import type { Locator, Page } from 'playwright-core';

export class StaleReference extends Error {
  readonly code = 'stale_reference';
}
/**
 * The thin layer over the library's references. The library never acted on a wrong element in this spike, but it waits its
 * whole time limit for one that is gone, and it takes any reference of the latest snapshot whoever holds it. Here a
 * reference counts only with the snapshot it came from, and an old one is refused at once.
 */
export class Refs {
  #current: { id: string; refs: Set<string> } | null = null;
  readonly #page: Page;
  constructor(page: Page) {
    this.#page = page;
    page.on('framenavigated', () => (this.#current = null));
  }
  async snapshot(): Promise<{ id: string; text: string }> {
    this.#current = null;
    let moved = false;
    const watch = (): void => void (moved = true);
    this.#page.on('framenavigated', watch);
    try {
      const text = await this.#page.ariaSnapshot({ mode: 'ai', timeout: 20_000 });
      const id = randomUUID();
      if (!moved) this.#current = { id, refs: new Set([...text.matchAll(/\[ref=(\w+)\]/g)].map((m) => m[1]!)) };
      return { id, text };
    } finally {
      this.#page.off('framenavigated', watch);
    }
  }
  /** Acts once, without the library's wait for an element that is gone. */
  async act(snapshotId: string, ref: string, what: (l: Locator) => Promise<unknown>): Promise<void> {
    if (this.#current?.id !== snapshotId || !this.#current.refs.has(ref)) throw new StaleReference(ref);
    const l = this.#page.getByRef(ref);
    if ((await l.count()) !== 1) throw new StaleReference(ref);
    await what(l);
  }
}
export function refOf(snapshot: string, role: string, name: string): string {
  const line = snapshot.split('\n').find((l) => l.includes(`${role} "${name}"`));
  const ref = /\[ref=(\w+)\]/.exec(line ?? '')?.[1];
  if (ref === undefined) throw new Error(`no ${role} "${name}" in the snapshot`);
  return ref;
}
