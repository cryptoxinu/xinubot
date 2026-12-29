import type { JsonObject } from '@xinu/proto';
import { isDeepStrictEqual } from 'node:util';

/** Request ids belong to one connection. Keep results only until this turn ends. */
export class ToolDeliveries<T> {
  #open = false;
  begin(): void {
    this.end();
    this.#open = true;
  }

  readonly #past = new Set<string | number>();
  readonly #now = new Map<
    string | number,
    { request: { name: string; args: JsonObject }; outcome: Promise<T> }
  >();

  end(): void {
    this.#open = false;
    for (const id of this.#now.keys()) this.#past.add(id);
    this.#now.clear();
  }

  run(id: unknown, name: string, args: JsonObject, execute: () => Promise<T>): Promise<T> | null {
    if (!this.#open) return null;
    if (typeof id !== 'string' && typeof id !== 'number') return null;
    if (this.#past.has(id)) return null;
    const request = { name, args };
    const seen = this.#now.get(id);
    if (seen !== undefined) return isDeepStrictEqual(seen.request, request) ? seen.outcome : null;
    if (this.#past.size + this.#now.size >= 4096) return null;
    const outcome = execute();
    this.#now.set(id, { request: structuredClone(request), outcome });
    return outcome;
  }
}
