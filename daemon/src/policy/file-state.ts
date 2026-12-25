import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { type Reader, meta } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

export const RULES_FILES = ['rules.yaml', 'grants.yaml'] as const;
export type RulesFile = (typeof RULES_FILES)[number];

/** What a file held when it was written: its text, and each entry by its key, all as digests. */
export interface Written {
  text: string;
  entries: Record<string, string>;
}
export interface FileState {
  written: Written | null;
  /** The text that is about to be written. After a crash the file holds this one or the last. */
  next?: Written;
  /** Entries on the disk that the owner has taken or declined, until the file is written again. */
  settled: Record<string, string>;
  /** The text of which the owner was told that it cannot be used. */
  refused?: string;
}

/** Stands in `settled` for an entry that is gone from the file. */
export const GONE = 'gone';
export const digestOf = (v: JsonObject): string => sha256Hex(canonicalJson(v));

const keyOf = (file: RulesFile): string => `rules_file:${file}`;

export function readState(r: Reader, file: RulesFile): FileState {
  const kept = meta(r, keyOf(file));
  return kept === null ? { written: null, settled: {} } : (JSON.parse(kept) as FileState);
}

export function keepState(t: Tx, file: RulesFile, state: FileState, now: number): void {
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE value <> excluded.value`,
  ).run([keyOf(file), canonicalJson(state as unknown as Json), now]);
}

/** In the transaction in which the owner answers: these entries of the file wait no longer. */
export function settleEntries(
  t: Tx,
  file: RulesFile,
  entries: readonly { key: string; digest: string }[],
  now: number,
): void {
  const state = readState(t, file);
  for (const { key, digest } of entries) state.settled[key] = digest;
  keepState(t, file, state, now);
}
