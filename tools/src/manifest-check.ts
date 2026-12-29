import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Manifest, type OnRow, digestOf, readManifests } from '../../daemon/src/access/manifest.ts';
import { PRESENT } from '../../daemon/src/access/rows.ts';
import { wordsOfNever, wordsOfRow } from '../../daemon/src/access/words.ts';
import type { Host, PortMap } from '../../daemon/src/host.ts';
import { modules } from '../../daemon/src/modules.ts';
import { noTrash } from '../../daemon/src/tools/files/trash.ts';
import type { DataDir } from '../../daemon/src/store/datadir.ts';
import { emptyRegistries, registeringAs } from '../../daemon/src/registry.ts';
import type { Tools } from '../../daemon/src/tools/registry.ts';
import type { Operation } from '../../daemon/src/tools/types.ts';
import { ROOT, isMain } from './lib.ts';

const FOLDER = 'daemon/src/access/manifests';
/** The manifests that a release has shipped, in their order. A release adds its line; nobody takes one away. */
const SHIPPED = 'shipped.json';
export interface Shipped {
  id: number;
  digest: string;
}

/** What the daemon can do, as it is registered. */
export interface Registered {
  operations: { place: string; effect: string; reach: 'own' | 'others'; deletes?: Operation['deletes'] }[];
  namespaces: string[];
}

export interface Checked extends Registered {
  present: Manifest;
  files: ReadonlyMap<string, Manifest>;
  shipped: readonly Shipped[];
}

const placeOf = (r: OnRow): string | null =>
  r.kind === 'operation' ? `${r.tool}.${r.operation}` : r.kind === 'namespace' ? r.namespace : null;
const twice = (all: readonly string[]): string[] => [...new Set(all.filter((x, i) => all.indexOf(x) !== i))];

/** Everything that is wrong, one sentence each. None: the owner is shown all that full access turns on. */
export function faultsOf(o: Checked): string[] {
  const { present } = o;
  const faults: string[] = [];
  const on = new Map(present.on.flatMap((r) => (placeOf(r) === null ? [] : [[placeOf(r) ?? '', r]])));
  const never = new Set(present.never.map((n) => n.what));
  const known = new Set([...o.operations.map((x) => x.place), ...o.namespaces]);

  for (const place of known)
    if (!on.has(place) && !never.has(place)) faults.push(`${place} is neither turned on nor kept off`);
  for (const place of on.keys()) {
    if (!known.has(place)) faults.push(`a row names ${place}, which does not exist`);
    if (never.has(place)) faults.push(`${place} is both turned on and kept off`);
  }
  for (const what of never)
    if (/^[a-z_]+\.[a-z_]+$/.test(what) && !known.has(what))
      faults.push(`${what} is kept off and does not exist`);
  for (const place of twice(present.on.flatMap((r) => placeOf(r) ?? [])))
    faults.push(`two rows cover ${place}`);
  for (const id of twice(present.on.map((r) => r.rowId))) faults.push(`the row ${id} is there twice`);
  // A rule against deleting goes by it. The tools of servers are judged call by call.
  for (const { place, effect, deletes } of o.operations)
    if (effect !== 'read' && deletes === undefined && !place.endsWith('.*'))
      faults.push(`${place} does not say whether something is gone after it`);
  for (const { place, effect, reach } of o.operations) {
    const row = on.get(place);
    if (row?.kind !== 'operation') continue;
    if (row.effect !== effect) faults.push(`${place} is ${effect}, and its row says ${row.effect}`);
    if (row.reach !== reach) faults.push(`${place} reaches ${reach}, and its row says ${row.reach}`);
  }

  // What was shipped stands as it was, and an id of it means the same row for good.
  const was = new Map<string, string>();
  for (const { id, digest } of o.shipped) {
    const m = o.files.get(digest);
    if (m === undefined || digestOf(m) !== digest || m.id !== id) {
      faults.push(`the manifest ${id} that was shipped is gone or was changed`);
      continue;
    }
    for (const r of m.on) was.set(r.rowId, JSON.stringify(r));
  }
  for (const r of present.on) {
    const before = was.get(r.rowId);
    if (before !== undefined && before !== JSON.stringify(r))
      faults.push(`the row ${r.rowId} was shipped with another content: give the new one a new id`);
  }
  const digest = digestOf(present);
  for (const id of twice([...o.files.values()].map((m) => String(m.id))))
    faults.push(`two manifests have the id ${id}`);
  const last = Math.max(0, ...o.shipped.map((s) => s.id));
  const isShipped = o.shipped.some((s) => s.digest === digest);
  if (!isShipped && present.id !== last + 1) faults.push(`the present manifest needs the id ${last + 1}`);
  if (!o.files.has(digest)) faults.push('the file of the present manifest is old: run pnpm manifest:write');
  for (const [name, m] of o.files)
    if (name !== digest && !o.shipped.some((s) => s.digest === name))
      faults.push(`the manifest ${m.id} (${name.slice(0, 8)}) is neither shipped nor the present one`);

  for (const m of [present, ...o.files.values()]) {
    for (const r of m.on)
      if (wordsOfRow(r.rowId) === undefined) faults.push(`the row ${r.rowId} has no words`);
    for (const { what } of m.never) if (wordsOfNever(what) === undefined) faults.push(`${what} has no words`);
  }
  return [...new Set(faults)];
}

/** Of one operation, what its row has to say. What it cannot do yet is registered once it can. */
const operationsOf = (tool: string, all: Record<string, Operation>): Registered['operations'] =>
  Object.entries(all).flatMap(([name, x]) =>
    x.notYet !== undefined
      ? []
      : [
          {
            place: `${tool}.${name}`,
            effect: typeof x.effect === 'string' ? x.effect : 'by_call',
            reach: x.reach ?? (x.effect === 'read' || x.effect === 'internal_write' ? 'own' : 'others'),
            ...(x.deletes === undefined ? {} : { deletes: x.deletes }),
          },
        ],
  );

/** Wires every module of the daemon as it ships, without starting any, and reads what it registered. */
export function registeredOperations(): Registered['operations'] {
  const nothing: unknown = new Proxy(() => undefined, {
    get: (_, k) => (k === 'then' ? undefined : nothing),
    apply: () => nothing,
  });
  const ports = new Map<string, unknown>();
  const later: { module: string; port: string; fn: (p: never) => void }[] = [];
  let module = '';
  const unused = (): never => {
    throw new Error('nothing is started here');
  };
  const host = {
    ...{ clock: nothing, log: nothing, store: nothing, port: unused, optional: () => null },
    provide: (k: keyof PortMap, v: unknown) => void ports.set(k, v),
    extend: (port: string, fn: (p: never) => void) => void later.push({ module, port, fn }),
  } as unknown as Host;
  emptyRegistries();
  const entries = modules({
    ...{ dir: { root: '/nonexistent' } as DataDir, redactor: nothing as never, address: { port: 0 } },
    ...{ link: () => nothing as never, shutdown: () => undefined, parts: () => [], toTrash: noTrash },
  });
  for (const { module: m } of entries) {
    module = m.name;
    registeringAs(m.name, () => m.wire(host));
  }
  for (const { module: name, port, fn } of later)
    if (ports.has(port)) registeringAs(name, () => fn(ports.get(port) as never));
  const tools = ports.get('toolRegistry') as Tools;
  return [
    ...tools.all().flatMap((t) => operationsOf(t.name, t.operations)),
    // What a source brings is judged under the name of the tool, and none is covered before a lane adds its rows.
    ...tools.sources().map(({ source }) => ({
      ...{ place: `${source.pattern}.*`, effect: 'by_call', reach: 'others' as const },
    })),
  ];
}

const HANDLERS = /let handlers: \[String: any NamespaceHandling\] = \[([^\]]*)\]/;
/** The namespaces for which Xinu Host has code. The one place that names them is the list in its assembly. */
export function installedNamespaces(assembly: string): string[] {
  const list = HANDLERS.exec(assembly)?.[1];
  if (list === undefined) throw new Error('the list of namespaces is not in the assembly of Xinu Host');
  return [...list.matchAll(/"([a-z.]+)"\s*:/g)].map((m) => m[1] ?? '');
}

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8');

export function manifestAt(root: string): Checked {
  const shipped = JSON.parse(read(root, `${FOLDER}/${SHIPPED}`)) as Shipped[];
  return {
    ...{ present: PRESENT, files: readManifests(join(root, FOLDER)), shipped },
    operations: registeredOperations(),
    namespaces: installedNamespaces(read(root, 'apps/mac/App/Assembly.swift')),
  };
}

/** Writes the file of the present manifest, and takes away those that were never shipped. */
function write(root: string): void {
  const folder = join(root, FOLDER);
  const shipped = new Set((JSON.parse(read(root, `${FOLDER}/${SHIPPED}`)) as Shipped[]).map((s) => s.digest));
  const digest = digestOf(PRESENT);
  for (const name of readdirSync(folder)) {
    const its = name.replace(/\.json$/, '');
    if (name !== SHIPPED && its !== digest && !shipped.has(its)) rmSync(join(folder, name));
  }
  const file = join(folder, `${digest}.json`);
  if (!existsSync(file)) writeFileSync(file, `${JSON.stringify(PRESENT, null, 2)}\n`);
}

if (isMain(import.meta.url)) {
  if (process.argv.includes('--write')) write(ROOT);
  const faults = faultsOf(manifestAt(ROOT));
  for (const f of faults) console.error(f);
  if (faults.length > 0) process.exitCode = 1;
  else console.log(`manifest ${PRESENT.id}: ${PRESENT.on.length} rows turned on`);
}
