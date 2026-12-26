import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';

/** `others` is the wider one: a row for it holds for the owner's own things too. */
export type RowReach = 'own' | 'others';
/** As it is registered. `by_call`: code decides for each call. */
export type RowEffect = 'read' | 'internal_write' | 'external_effect' | 'by_call';

/** One thing that full access turns on. `rowId` is fixed for good: a row that changes in any way gets a new one. */
export type OnRow =
  | {
      rowId: string;
      kind: 'operation';
      tool: string;
      operation: string;
      reach: RowReach;
      effect: RowEffect;
      lane: string;
    }
  | {
      rowId: string;
      kind: 'namespace';
      namespace: string;
      machines: 'host' | 'node' | 'both';
      lane: string;
    }
  /** The first choice that a sheet offers, and nothing more. */
  | { rowId: string; kind: 'default'; key: string; value: Json; lane: string };

/** What full access never turns on, with the rule that says so. `what` is `tool.operation`, a namespace, or a name in `words.ts`. */
export interface NeverRow {
  what: string;
  rule: string;
}

/** All that the choice "Full access" turns on. The owner signs its digest, so what was shipped is never edited. */
export interface Manifest {
  /** Rises by one, and is never used again. */
  id: number;
  on: OnRow[];
  never: NeverRow[];
}

export const digestOf = (m: Manifest): string => sha256Hex(canonicalJson(m as unknown as JsonObject));

export const MANIFESTS = join(import.meta.dirname, 'manifests');
const FILE = /^([0-9a-f]{64})\.json$/;

/** Every manifest that this build holds, by its digest. One that is not what its name says stops the start. */
export function readManifests(folder: string): Map<string, Manifest> {
  const found = new Map<string, Manifest>();
  for (const name of readdirSync(folder).sort()) {
    const digest = FILE.exec(name)?.[1];
    if (digest === undefined) continue;
    const manifest = JSON.parse(readFileSync(join(folder, name), 'utf8')) as Manifest;
    if (digestOf(manifest) !== digest) throw new Error(`the manifest ${name} is not what it was`);
    found.set(digest, manifest);
  }
  return found;
}
