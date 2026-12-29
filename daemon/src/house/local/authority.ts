import type { Duplex } from 'node:stream';
import type { Json, OwnerHouseAct, OwnerHouseChoice, OwnerProposal, OwnerSigned } from '@xinu/proto';
import { canonicalJson, parseCanonical, sha256Hex, verifySignature } from '@xinu/proto/canonical';
import type { Clock } from '../../ports.ts';
import type { Ability, Value } from '../model.ts';
import type { ApprovalKey, SaidKeys } from '../ports.ts';
import type { Ear } from './secrets.ts';
import { opensOnArrival } from './rule-sheet.ts';

/** One signature is one act inside this time (R-477). */
export const ACT_MS = 30_000;
/** The daemon and this program read the same clock, and the app knows it from the pings of the stream. */
const SLIP_MS = 2_000;
/** More than any owner has devices. */
const MOST = 64;

interface Wished {
  part: string;
  ability: Ability;
  value: Value;
}

/**
 * The last look before a way opens (rule 55). The keys come from Xinu Host over the pair of descriptors that it made for
 * this program alone, and never from `xinud`: whatever that one says, nothing here unlocks without the owner's hand.
 */
export class Authorities implements Ear {
  readonly #clock: Pick<Clock, 'now'>;
  /** What was signed before the program began could have been used in the one before it. */
  readonly #since: number;
  #known: { epoch: number; keys: ReadonlyMap<string, ApprovalKey> } | null = null;
  /** What was used, until its time is over by itself. */
  readonly #used = new Map<string, number>();

  constructor(clock: Pick<Clock, 'now'>) {
    this.#clock = clock;
    this.#since = clock.now();
  }

  /** `{"approvals": {"epoch": 3, "keys": [...]}}`, or null for "not known". */
  hear(line: object): void {
    if ('approvals' in line) this.#known = readKeys(line.approvals);
  }
  forget(): void {
    this.#known = null;
  }

  /**
   * Whether the owner has signed this act, or lets this part be set to it by itself. A signed act is spent by the asking.
   * `sheet`: what they read when they signed a rule, which opens what stands in it for as long as it is a rule (R-709).
   */
  allows(w: Wished, signed: OwnerSigned, sheet?: string): boolean {
    const known = this.#known;
    const key = known?.keys.get(signed.keyId);
    if (known === null || key === undefined) return false;
    const body = bodyIn(signed.body);
    if (body === null || !verifySignature(signed.body, signed.signature, key.pub)) return false;
    if (body.deviceId !== key.device || body.epoch !== known.epoch) return false;
    if (body.kind === 'proposal')
      return sheet !== undefined && body.diffDigest === sha256Hex(sheet) && opensOnArrival(sheet, w);
    if (body.part !== w.part) return false;
    return body.kind === 'house_act' ? this.#isOfNow(body, w) : lets(body, w);
  }

  #isOfNow(body: OwnerHouseAct, w: Wished): boolean {
    const now = this.#clock.now();
    for (const [nonce, until] of this.#used) if (until <= now) this.#used.delete(nonce);
    const isIt = body.ability === w.ability && canonicalJson(body.value) === canonicalJson(w.value);
    const isInTime =
      body.at >= this.#since - SLIP_MS &&
      body.at <= now + SLIP_MS &&
      now < Math.min(body.expiresAt, body.at + ACT_MS);
    if (!isIt || !isInTime || this.#used.has(body.nonce)) return false;
    this.#used.set(body.nonce, body.at + ACT_MS + SLIP_MS);
    return true;
  }
}

const COMMON = ['v', 'kind', 'expiresAt', 'epoch', 'deviceId', 'nonce'];
const OF_PART = [...COMMON, 'part', 'name'];
/** Of each body: what it has to have, and what it may have beside that. */
const FIELDS: Readonly<Record<string, readonly [needed: readonly string[], more: readonly string[]]>> = {
  house_act: [[...OF_PART, 'ability', 'value', 'at'], []],
  house_choice: [OF_PART, ['choice', 'min', 'max']],
  proposal: [[...COMMON, 'proposalId', 'diffDigest', 'confirmReplace'], ['automations']],
};
const NUMBERS: ReadonlySet<string> = new Set(['v', 'expiresAt', 'epoch', 'at', 'min', 'max']);
const OTHERS: Readonly<Record<string, string>> = { confirmReplace: 'boolean', automations: 'object' };
const typeOf = (field: string): string => OTHERS[field] ?? (NUMBERS.has(field) ? 'number' : 'string');
type Body = OwnerHouseAct | OwnerHouseChoice | OwnerProposal;
/**
 * The bodies that count here, or null. Read by hand: `xinud` has held them against the schema, and the validators of
 * the whole protocol would take more memory than all else in this program that rests.
 */
function bodyIn(text: string): Body | null {
  let v: Json;
  try {
    v = parseCanonical(text);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v) || v['v'] !== 1) return null;
  const kind = v['kind'];
  const fields = typeof kind === 'string' && Object.hasOwn(FIELDS, kind) ? FIELDS[kind] : undefined;
  if (fields === undefined) return null;
  const [needed, more] = fields;
  if (Object.keys(v).some((k) => !needed.includes(k) && !more.includes(k))) return null;
  const isGood = Object.entries(v).every(([k, x]) => k === 'value' || typeof x === typeOf(k));
  if (!isGood || needed.some((k) => !Object.hasOwn(v, k))) return null;
  return v as unknown as Body;
}

/** A choice stands until it is taken back, so the time of its signing says nothing. */
function lets(body: OwnerHouseChoice, { ability, value }: Wished): boolean {
  if (body.choice !== undefined) return body.choice === 'always';
  const { min, max } = body;
  return (
    ability === 'target' &&
    typeof value === 'number' &&
    min !== undefined &&
    max !== undefined &&
    value >= min &&
    value <= max
  );
}

/** One that is not as it must be makes the whole list unknown. */
function readKeys(said: unknown): { epoch: number; keys: Map<string, ApprovalKey> } | null {
  if (typeof said !== 'object' || said === null) return null;
  const { epoch, keys } = said as { epoch?: Json; keys?: unknown };
  if (typeof epoch !== 'number' || !Array.isArray(keys) || keys.length > MOST) return null;
  const all = new Map<string, ApprovalKey>();
  for (const k of keys as Partial<Record<keyof ApprovalKey, unknown>>[]) {
    if (typeof k?.id !== 'string' || typeof k.device !== 'string' || typeof k.pub !== 'string') return null;
    all.set(k.id, { id: k.id, device: k.device, pub: k.pub });
  }
  return { epoch, keys: all };
}

/** The other end, for whoever stands in the place of Xinu Host. */
export function sayKeys(stream: Duplex, approvals: SaidKeys | null): void {
  if (stream.writable) stream.write(`${JSON.stringify({ approvals })}\n`);
}
