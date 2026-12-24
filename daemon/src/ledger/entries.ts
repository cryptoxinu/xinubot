import type { Proof, ProofBody } from '@xinu/proto';

// The lines of `ledger/revocations.jsonl`: ids, digests, key ids and times, and never a text, a reason, a name or a path.

/** Of memory (L12). */
export interface PurgeEntry {
  v: 1;
  kind: 'purge';
  tombstoneId: string;
  at: number;
  refs: string[];
  digests: string[];
  gitObjects: string[];
  keepOldSets: boolean;
}
export interface ForgetEntry {
  v: 1;
  kind: 'forget' | 'forget_undone';
  tombstoneId: string;
  at: number;
  refs: string[];
}
/** A message that was seen deleted at its service. `digests`: of its ids, as rows get new ones. */
export interface ServiceDeleteEntry {
  v: 1;
  kind: 'service_delete';
  id: string;
  at: number;
  account: string;
  digests: string[];
}
export type MemoryLedgerEntry = PurgeEntry | ForgetEntry | ServiceDeleteEntry;

/** Trust that ended, and does not come back with an older copy of the database (SEC-172). */
export type TrustEntry = { v: 1; at: number } & (
  | { kind: 'device'; deviceId: string; keyIds: string[] }
  | { kind: 'key'; keyId: string; deviceId: string; why: 'dropped' | 'replaced' }
  | { kind: 'host_approval'; id: string }
  | { kind: 'stopped'; thing: string; id: string }
);
export type LedgerEntry = MemoryLedgerEntry | TrustEntry;
export type LedgerKind = LedgerEntry['kind'];
/** `prev`: SHA-256 of the line before, as it stands in the file. */
export type LedgerLine = { n: number; prev: string; proof?: Proof } & LedgerEntry;

export const idOf = (e: LedgerEntry): string => {
  switch (e.kind) {
    case 'device':
      return e.deviceId;
    case 'key':
      return e.keyId;
    case 'host_approval':
    case 'stopped':
    case 'service_delete':
      return e.id;
    case 'purge':
    case 'forget':
    case 'forget_undone':
      return e.tombstoneId;
  }
};
/** What the owner can switch on again, so that it can end more than once. */
export type SwitchEntry = Extract<TrustEntry, { kind: 'host_approval' | 'stopped' }>;
export const isSwitch = (e: LedgerEntry): e is SwitchEntry =>
  e.kind === 'host_approval' || e.kind === 'stopped';
/** Two lines with the same name say the same. Each end of a switch is a line of its own. */
export const nameOf = (e: LedgerEntry): string =>
  [e.kind, ...(e.kind === 'stopped' ? [e.thing] : []), idOf(e), ...(isSwitch(e) ? [e.at] : [])].join(' ');

/** What the daemon signs of a line, for the clients. Null: this kind is for the daemon alone. */
export function proofBodyOf(e: LedgerEntry): ProofBody | null {
  if (e.kind === 'purge') return { v: 1, kind: 'purge', id: e.tombstoneId, refs: e.refs };
  if (e.kind === 'device') return { v: 1, kind: 'device', id: e.deviceId, refs: e.keyIds };
  if (e.kind === 'key') return { v: 1, kind: 'key', id: e.keyId, refs: [e.deviceId] };
  return null;
}

const text = (v: unknown): boolean => typeof v === 'string';
const texts = (v: unknown): boolean => Array.isArray(v) && v.every(text);
type Form = Record<string, (v: unknown) => boolean>;
const FORMS: Readonly<Record<LedgerKind, Form>> = {
  purge: {
    ...{ tombstoneId: text, refs: texts, digests: texts, gitObjects: texts },
    keepOldSets: (v) => typeof v === 'boolean',
  },
  forget: { tombstoneId: text, refs: texts },
  forget_undone: { tombstoneId: text, refs: texts },
  service_delete: { id: text, account: text, digests: texts },
  device: { deviceId: text, keyIds: texts },
  key: { keyId: text, deviceId: text, why: (v) => v === 'dropped' || v === 'replaced' },
  host_approval: { id: text },
  stopped: { thing: text, id: text },
};

const FORM_OF = new Map<unknown, Form>(Object.entries(FORMS));

/** Null when the text is no line of a ledger. */
export function readLine(line: string): LedgerLine | null {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof v !== 'object' || (v as unknown) === null) return null;
  const { kind, proof } = v;
  const form = FORM_OF.get(kind);
  const common = v['v'] === 1 && Number.isSafeInteger(v['n']) && Number.isFinite(v['at']) && text(v['prev']);
  if (form === undefined || !common || !Object.entries(form).every(([field, fits]) => fits(v[field])))
    return null;
  if (proof !== undefined) {
    if (typeof proof !== 'object' || proof === null) return null;
    const { keyId, sig } = proof as Record<string, unknown>;
    if (!text(keyId) || !text(sig)) return null;
  }
  return v as unknown as LedgerLine;
}

/** The entry of a line, without what belongs to its place in the file. */
export function entryOf(line: LedgerLine): { entry: LedgerEntry; proof?: Proof } {
  const { proof, ...rest } = line;
  const entry: Partial<LedgerLine> = rest;
  delete entry.n;
  delete entry.prev;
  return { entry: entry as LedgerEntry, ...(proof === undefined ? {} : { proof }) };
}
