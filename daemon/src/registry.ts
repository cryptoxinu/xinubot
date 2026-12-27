import { XinuError } from './errors.ts';

/** What the modules of one process have registered. A registry takes entries only while the host wires them. */
const all: Registry<string, unknown>[] = [];
let wiring: string | null = null;

/** Things that modules hand over in `wire`: routes, tools, hooks, jobs, floors, connectors. */
export class Registry<K extends string, V> {
  readonly what: string;
  readonly #entries = new Map<K, { value: V; module: string }>();

  constructor(what: string) {
    this.what = what;
    all.push(this);
  }

  add(key: K, value: V): void {
    if (wiring === null)
      throw new XinuError('conflict', `the ${this.what} ${key} came after the registries had closed`);
    const there = this.#entries.get(key);
    if (there !== undefined) {
      throw new XinuError(
        'conflict',
        `the ${this.what} ${key} belongs to ${there.module}; ${wiring} registered it too`,
      );
    }
    this.#entries.set(key, { value, module: wiring });
  }

  get(key: K): V | undefined {
    return this.#entries.get(key)?.value;
  }

  keys(): K[] {
    return [...this.#entries.keys()];
  }

  moduleOf(key: K): string | null {
    return this.#entries.get(key)?.module ?? null;
  }

  clear(): void {
    this.#entries.clear();
  }
}

/** Runs `fn` as the module `name`: what it registers, it owns. */
export function registeringAs<T>(name: string, fn: () => T): T {
  wiring = name;
  try {
    return fn();
  } finally {
    wiring = null;
  }
}

/** Who is being wired now. Null: nobody. */
export const wiringNow = (): string | null => wiring;

/** The host calls this before it wires anything. */
export function emptyRegistries(): void {
  for (const r of all) r.clear();
}

export function ownerIn(what: string, key: string): string | null {
  return all.find((r) => r.what === what && r.moduleOf(key) !== null)?.moduleOf(key) ?? null;
}
