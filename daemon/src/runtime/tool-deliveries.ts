import type { JsonObject } from '@xinu/proto';
import { isDeepStrictEqual } from 'node:util';

/** Request ids belong to one connection. Keep results only until this turn ends. */
export class ToolDeliveries<T> {
  #open = false;
  begin(): void {
    this.end();
    this.#open = true;
  }

  readonly #now = new Map<
    string | number,
    { request: { name: string; args: JsonObject }; outcome: Promise<T> }
  >();

  end(): void {
    this.#open = false;
    this.#now.clear();
  }

  run(id: unknown, name: string, args: JsonObject, execute: () => Promise<T>): Promise<T> | null {
    if (!this.#open) return null;
    if (typeof id !== 'string' && typeof id !== 'number') return execute();
    const request = { name, args };
    const seen = this.#now.get(id);
    if (seen !== undefined) return isDeepStrictEqual(seen.request, request) ? seen.outcome : null;
    if (this.#now.size >= 4096) return null;
    const outcome = execute();
    this.#now.set(id, { request: structuredClone(request), outcome });
    return outcome;
  }
}
