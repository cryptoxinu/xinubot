import type { Json, JsonObject } from '../gen/ts/index.ts';
import type { Addition } from './additions.ts';

export type { Addition };

/** The daemon at the other end is older than what was asked of it. Nothing was sent. */
export class NotYetThere extends Error {
  readonly since: number;
  constructor(since: number) {
    super(`the daemon speaks no protocol ${since} yet`);
    this.name = 'NotYetThere';
    this.since = since;
  }
}

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** What stands at this place of a body, or at each place that the way leads to. */
function* reach(v: Json | undefined, [step, ...rest]: readonly string[]): Generator<Json> {
  if (v === undefined) return;
  if (step === undefined) yield v;
  else if (step === '[]') for (const x of Array.isArray(v) ? v : []) yield* reach(x, rest);
  else if (isObject(v)) {
    const [name = '', member] = step.split('=');
    if (member === undefined) yield* reach(v[name], rest);
    else if (v[name] === member) yield* reach(v, rest);
  }
}

/**
 * The body as a daemon takes it whose newest protocol is `max`. A field that is newer is left out. For a route or a value
 * that is newer it throws: a "tonight" that went missing on the way would be done now.
 */
export function asOf(
  max: number,
  route: string,
  body: JsonObject,
  additions: readonly Addition[],
): JsonObject {
  const newer = additions.filter((a) => a.route === route && a.since > max);
  if (newer.length === 0) return body;
  for (const { at, is, since } of newer) {
    if (at.length === 0) throw new NotYetThere(since);
    if (is !== undefined && [...reach(body, at)].includes(is)) throw new NotYetThere(since);
  }
  const less = structuredClone(body);
  for (const { at, is } of newer) {
    const name = at.at(-1) ?? '';
    if (is !== undefined) continue;
    for (const holder of reach(less, at.slice(0, -1))) if (isObject(holder)) delete holder[name];
  }
  return less;
}

/** The route of the protocol that a method and a path name. Words that stand there win over places that hold anything. */
export function routeOf(method: string, path: string, routes: readonly string[]): string | null {
  const parts = path.split('?')[0]?.split('/') ?? [];
  const names = (route: string): boolean => {
    const [its, form = ''] = route.split(' ');
    const steps = form.split('/');
    return (
      its === method &&
      steps.length === parts.length &&
      steps.every((s, i) => s === parts[i] || (s.startsWith('{') && parts[i] !== ''))
    );
  };
  const holes = (route: string): number => route.split('{').length;
  return routes.filter(names).sort((a, b) => holes(a) - holes(b))[0] ?? null;
}
