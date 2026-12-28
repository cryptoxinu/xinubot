import type { JsonObject, Labels, MailTarget, Mode, SendTarget, Subject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { mailAddress } from '../connectors/shared/mail-address.ts';
import { strictest } from '../engine/planner.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { audienceNow } from './audience.ts';
import { type Where, type WorkSays, subjectRule, workRules } from './registries.ts';
import { modeOf } from './settings.ts';
import type { AccountKind, ProposedAction } from './types.ts';

export interface AccountRow {
  id: string;
  kind: AccountKind;
  space: string;
  binding: number;
  paused: boolean;
  removing: boolean;
}
export interface Person {
  account: string;
  handle: string;
}
/** The two digests by which another copy of a send is found. */
export interface SendKeys {
  targetKey: string;
  textDigest: string;
}

/** One action as steps 1 to 7 see it: read once, inside the transaction that judges it. */
export interface Case {
  t: Tx;
  now: number;
  a: ProposedAction & { run: NonNullable<ProposedAction['run']>; labels: Labels };
  run: Run;
  account: AccountRow | null;
  where: Where;
  /** What a grant or a refusal can name, narrowest first. */
  subjects: Subject[];
  /** An effect outside, or one that nobody has classed. */
  external: boolean;
  /** A device that the owner has removed since began this run, or one above it (R-578). */
  isLeftBehind: boolean;
  send: SendTarget | null;
  /** A send, also one through a desktop application. */
  sends: boolean;
  recipients: Person[];
  keys: SendKeys | null;
  /** What the owner's rules for the work of this run say to it. */
  work: WorkSays | null;
}

const isRecord = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const texts = (v: unknown): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string'))
    throw new XinuError('invalid_argument', 'the target of a send names its people in lists');
  return v;
};

/** The target as that of a message, whatever the tool says of itself. */
export function sendTargetOf(target: JsonObject): SendTarget | null {
  const { channel, account } = target;
  if (channel !== 'mail' && channel !== 'slack' && channel !== 'text') return null;
  if (typeof account !== 'string') throw new XinuError('invalid_argument', 'a send names its account');
  return target as unknown as SendTarget;
}

/**
 * An address in the form in which two are compared: for a mail address the one that everything here uses (`mailAddress`). An
 * id of a service has no sign in it.
 */
export function handleOf(handle: string): string {
  const plain = handle.trim().normalize('NFC');
  return plain.includes('@') ? (mailAddress(plain) ?? plain.toLowerCase()) : plain;
}

/** An entry that a mail program could read as two addresses, or as a name beside one, would hide who gets it. */
function oneAddress(handle: string): string {
  if (!/^[^\s\p{Cc},;:<>()[\]"\\@]+@[^\s\p{Cc},;:<>()[\]"\\@/?#%]+$/u.test(handle.trim()))
    throw new XinuError('invalid_argument', 'a mail names each of its people by one plain address');
  return handle;
}

/** The signed list also says which addresses are visible. Keep those roles for comparison with an order. */
export interface Mailbox {
  role: 'to' | 'cc' | 'bcc';
  handle: string;
}
export const mailboxesOf = (target: MailTarget): Mailbox[] =>
  (['to', 'cc', 'bcc'] as const).flatMap((role) =>
    texts(target[role]).map((address) => ({ role, handle: oneAddress(address) })),
  );

/** Who gets it, from the target that is signed and from what the tool states: whoever is in one of them counts. */
export function recipientsOf(target: SendTarget | null, stated: readonly Person[]): Person[] {
  const people = [...stated];
  if (target !== null) {
    const { account } = target;
    const handles =
      target.channel === 'mail'
        ? mailboxesOf(target).map((x) => x.handle)
        : target.channel === 'slack'
          ? texts([target.conversation])
          : texts(target.participants);
    people.push(...handles.map((handle) => ({ account, handle })));
  }
  const seen = new Map<string, Person>();
  for (const p of people) {
    const handle = handleOf(p.handle);
    seen.set(JSON.stringify([p.account, handle]), { account: p.account, handle });
  }
  return [...seen.values()];
}

export function findAccount(r: Reader, id: string): AccountRow | null {
  const row = r
    .prepare(
      `SELECT a.id, a.kind, a.space, a.binding, a.state, a.paused, s.paused AS suite_paused, s.state AS suite_state
       FROM accounts a LEFT JOIN accounts s ON s.id = json_extract(a.config, '$.connection.suite')
       WHERE a.id = ?`,
    )
    .get([id]);
  if (row === undefined) return null;
  return {
    ...{ id, kind: String(row['kind']), space: String(row['space']), binding: Number(row['binding']) },
    paused: row['paused'] === 1 || row['suite_paused'] === 1,
    removing: row['state'] === 'removing' || row['suite_state'] === 'removing',
  };
}

/** The same without these fields. */
export const omit = <T extends object, K extends keyof T>(x: T, ...fields: K[]): Omit<T, K> =>
  Object.fromEntries(Object.entries(x).filter(([k]) => !fields.includes(k as K))) as Omit<T, K>;

export const sameJson = (a: unknown, b: unknown): boolean =>
  canonicalJson(a as JsonObject) === canonicalJson(b as JsonObject);

/**
 * What this run may now: the strictest of what it and each run above it was given at its start, and of what their bots
 * have at this moment. A signature is checked at every use (R-265), so a mode ends with it, also for a run at work.
 */
function modeNow(r: Reader, run: Run): Mode {
  return withAbove(r, run)
    .map((x) => strictest(x.mode, modeOf(r, x.bot)))
    .reduce(strictest);
}
/** The run and those that began it, itself first. */
function withAbove(r: Reader, run: Run): Run[] {
  const all = [run];
  for (let up = run.parentId; up !== undefined;) {
    const above = findRun(r, up);
    if (above === null) break;
    all.push(above);
    up = above.parentId;
  }
  return all;
}
/** Whether a device that was removed since had a word in it: wrote to it, or answered what it asked. */
const isOfGone = (r: Reader, run: Run): boolean =>
  withAbove(r, run).some(
    ({ id }) =>
      r
        .prepare(
          `SELECT 1 FROM messages m JOIN devices d ON d.id = m.device_id
           WHERE m.run_id = ?1 AND m.role = 'owner' AND d.state = 'revoked'
           UNION ALL SELECT 1 FROM cards c JOIN devices d ON d.id = c.resolved_by
           WHERE c.run_id = ?1 AND c.kind IN ('question', 'secret_form', 'draft') AND d.state = 'revoked' LIMIT 1`,
        )
        .get([id]) !== undefined,
  );

/**
 * Reads what is needed to judge `p`. Throws for an action that contradicts itself; the caller makes that a block.
 * `keys` come from `sendKeys` at evaluation and from the stored row at dispatch.
 */
export function caseOf(t: Tx, p: ProposedAction, now: number, labels: Labels, keys: SendKeys | null): Case {
  const given = findRun(t, p.runId);
  if (given === null) throw new XinuError('not_found', 'no such run');
  const run = { ...given, mode: modeNow(t, given) };
  if (!isRecord(p.target)) throw new XinuError('invalid_argument', 'an action says what it acts on');
  const stated = typeof p.target['account'] === 'string' ? p.target['account'] : null;
  // The signature covers the target, so an account that is not in it would not be signed.
  if (stated !== p.account)
    throw new XinuError('invalid_argument', 'the account of the action is not that of its target');
  if (p.typed !== undefined && p.typed.origin !== p.target['origin'])
    throw new XinuError('invalid_argument', 'the page of the action is not that of its target');
  const account = p.account === null ? null : findAccount(t, p.account);
  if (p.account !== null && account === null) throw new XinuError('not_found', 'no such account');
  const send = sendTargetOf(p.target);
  const recipients = recipientsOf(send, p.recipients ?? []);
  const sends = send !== null || (p.risks.includes('desktop_commit') && recipients.length > 0);
  if (sends && ((p.intentId ?? '') === '' || keys === null))
    throw new XinuError('invalid_argument', 'a send says what it is for');
  const where = { tool: p.tool, operation: p.operation, kind: account?.kind ?? null };
  const subjects = subjectRule(where)?.(p.target, p.payload) ?? [];
  const first = subjects[0] ?? null;
  const audience = audienceNow(where, p.target);
  if (subjectRule(where) !== undefined && !sameJson(p.subject, first))
    throw new XinuError('invalid_argument', 'the action names another subject than its target has');
  const a: Case['a'] = {
    ...{ ...p, subject: first, labels },
    // As it is now, and not as it was when the action was stored.
    ...(audience === undefined ? {} : { audience }),
    run: {
      ...{ bot: run.bot, space: run.space, source: run.source },
      ...{ attended: run.attended, mode: run.mode },
    },
  };
  return {
    ...{ t, now, a, run, account, where, subjects, send, sends, recipients, keys },
    external: sends || (p.effect !== 'read' && p.effect !== 'internal_write'),
    isLeftBehind: isOfGone(t, given),
    work: workRules()?.of(t, a, now) ?? null,
  };
}
