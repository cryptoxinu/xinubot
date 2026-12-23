export interface Fault {
  /** Where in the value, as field names and indexes. Never holds content. */
  path: string;
  rule: string;
}

/** True when the value is of the type. `faults` says what was wrong with the last value, as Ajv does. */
export interface Validator<T> {
  (value: unknown): value is T;
  faults: Fault[];
}

interface Compiled {
  (value: unknown): boolean;
  errors?: { instancePath: string; keyword: string }[] | null;
}

export const MAX_DEPTH = 64;
export const MAX_VALUES = 1_000_000;

/** The limit a value passes, or null. It keeps its own stack, so no input can exhaust the one of the process. */
export function overLimit(value: unknown): 'depth' | 'size' | null {
  let level: unknown[] = [value];
  let seen = 0;
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_DEPTH) return 'depth';
    seen += level.length;
    const next: unknown[] = [];
    for (const v of level) {
      if (typeof v !== 'object' || v === null) continue;
      const children: unknown[] = Array.isArray(v) ? v : Object.values(v);
      if (seen + next.length + children.length > MAX_VALUES) return 'size';
      for (const c of children) next.push(c);
    }
    level = next;
  }
  return null;
}

/** How much a value holds: one for each value, and the length of every string and field name. */
export function sizeOf(value: unknown): number {
  const stack: unknown[] = [value];
  let size = 0;
  while (stack.length > 0) {
    const v = stack.pop();
    size += 1;
    if (typeof v === 'string') size += v.length;
    if (typeof v !== 'object' || v === null) continue;
    if (!Array.isArray(v)) for (const key of Object.keys(v)) size += key.length;
    for (const child of Object.values(v)) stack.push(child);
  }
  return size;
}

export function validator<T>(compiled: Compiled): Validator<T> {
  const check = (value: unknown): value is T => {
    const limit = overLimit(value);
    const ok = limit === null && compiled(value);
    self.faults =
      limit === null
        ? (compiled.errors ?? []).map((e) => ({ path: e.instancePath, rule: e.keyword }))
        : [{ path: '', rule: limit }];
    return ok;
  };
  const self: Validator<T> = Object.assign(check, { faults: [] as Fault[] });
  return self;
}
