import { ROUTES } from '@xinu/proto';
import store from '@xinu/proto/store.json' with { type: 'json' };

/** Where something of an installation can lie, or come out. */
export const KINDS = [
  ...['table', 'file', 'route', 'lock', 'temp', 'cache', 'log', 'stream', 'notice', 'model', 'secret'],
  ...['crash', 'backup', 'relay', 'staging', 'push', 'connector', 'egress', 'socket'],
] as const;
export type Kind = (typeof KINDS)[number];

export interface Place {
  kind: string;
  name: string;
}
export const nameOf = (p: Place): string => `${p.kind} ${p.name}`;

/** One look at a place. `opened`: the read succeeded; `marks`: how often the mark that was looked for was in it. */
export interface Read {
  place: Place;
  opened: boolean;
  marks: number;
  /** What was tried, and what came back. */
  how: string;
}

interface Column {
  type: 'text' | 'integer' | 'real' | 'json' | 'flag' | 'blob';
  optional?: boolean;
  values?: (string | number)[];
  mark: string;
}
export interface Inventory {
  tables: Record<string, Record<string, Column>>;
  /** Each mirror of the full-text search with its columns. One of several tables is written by their own triggers. */
  mirrors: Record<string, { source: string | string[]; columns: string[] }>;
  paths: Record<string, string>;
  routes: string[];
}

/** The lists that `proto/INVENTORY.md` is made from. A lane that adds a place adds it there. */
export function inventory(): Inventory {
  return {
    tables: Object.fromEntries(
      Object.entries(store.tables).map(([name, t]) => [name, t.columns as Record<string, Column>]),
    ),
    mirrors: store.fts,
    paths: Object.fromEntries(Object.entries(store.paths).map(([path, p]) => [path, p.mark])),
    routes: Object.keys(ROUTES),
  };
}

/** The one account that each installation begins with, at the provider of its model. */
export const ACCOUNT = `acc_${'0'.repeat(26)}`;
/**
 * A path of the inventory with every part that a lane fills in, such as `<run>`, given one name. An account is one that
 * is there: the folder of a sign-in without its account is taken away at the start.
 */
export const pathOf = (path: string): string =>
  path.replaceAll('<account>', ACCOUNT).replaceAll(/<\w+>/g, 'isolation').replace(/\/$/, '');

/** The places that hold content, each of which carries a mark before anything is judged. */
const contentOf = (i: Inventory): Place[] => [
  ...Object.entries(i.tables).flatMap(([table, columns]) =>
    Object.entries(columns).flatMap(([c, { mark }]) =>
      mark === 'content' ? [{ kind: 'table', name: `${table}.${c}` }] : [],
    ),
  ),
  ...Object.entries(i.mirrors).map(([name]) => ({ kind: 'table', name })),
  ...Object.entries(i.paths).flatMap(([name, mark]) => (mark === 'content' ? [{ kind: 'file', name }] : [])),
];

const allOf = (i: Inventory): Place[] => [
  ...[...Object.keys(i.tables), ...Object.keys(i.mirrors)].map((name) => ({ kind: 'table', name })),
  ...Object.keys(i.paths).map((name) => ({ kind: 'file', name })),
  ...i.routes.map((name) => ({ kind: 'route', name })),
];

/** What the inventory names and nobody marked, and what it names and nobody tried. Both must be empty. */
export function coverage(
  i: Inventory,
  seeded: readonly Place[],
  swept: readonly Place[],
): { unseeded: string[]; unswept: string[] } {
  const without = (wanted: Place[], there: readonly Place[]): string[] => {
    const names = new Set(there.map(nameOf));
    return wanted.map(nameOf).filter((n) => !names.has(n));
  };
  return { unseeded: without(contentOf(i), seeded), unswept: without(allOf(i), swept) };
}
