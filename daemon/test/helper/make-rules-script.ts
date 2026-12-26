/**
 * Writes `rules.json`: one script of signed rules for the memory of Xinu Host and for its twin in the tests of the daemon.
 * What each step must answer stands here, written by hand; what is known after it is taken from the twin, and Xinu Host
 * must say the same. Run it again after a change: `node daemon/test/helper/make-rules-script.ts`. The keys are new each
 * time and are not kept.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ActionContent,
  Json,
  JsonObject,
  PolicyClosed,
  PolicyRule,
  PolicyVerdict,
  SignedEarlier,
} from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { actionDigest, canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { HostMemory } from '../support/host-memory.ts';
import { type Signer, newSigner } from '../support/signer.ts';
import { type Fill, fill, knownIn } from './fill.ts';

const START = 1_800_000_000_000;
const EPOCH = 7;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LEAP = 2 ** 20;

const signer = (n: number): Signer => {
  const s = newSigner(`dev_01JZ000000000000000000000${n}`);
  const keyId = keyIdOf(s.pub);
  return { ...s, keyId, sign: (body) => ({ ...s.sign(body), keyId }) };
};
/** `late`: a key that Xinu Host gets to know in the middle of a case. */
const [phone, laptop, stranger, late] = [signer(0), signer(1), signer(9), signer(2)];

type Answer = PolicyVerdict['verdict'] | 'done';
interface Step {
  method: string;
  /** Milliseconds after the start. */
  at?: number;
  /** Before this step it gets to know the key that signed all along. */
  learns?: true;
  /** Before this step its health check has run. */
  prunes?: true;
  params: JsonObject;
  answer: Answer;
}
const nowKnown = (s: Step): Step => ({ ...s, learns: true });
const checked = (s: Step): Step => ({ ...s, prunes: true });
const seen = (rule: PolicyRule, answer: Answer, at?: number): Step => ({
  ...{ method: 'system.policy_seen', params: rule as unknown as JsonObject, answer },
  ...(at === undefined ? {} : { at }),
});
const closed = (what: PolicyClosed, answer: Answer = 'current', at?: number): Step => ({
  ...{ method: 'system.policy_closed', params: what as unknown as JsonObject, answer },
  ...(at === undefined ? {} : { at }),
});

const MAIL = '*/*/mail.send';
interface Say {
  version?: number;
  epoch?: number;
  at?: number;
  key?: string;
  kind?: PolicyRule['kind'];
  by?: Signer;
  /** Whom the body names, when that is not the one who signs. */
  device?: string;
  diff?: string;
}
const lineOf = (kind: string, key: string, value: Json): string =>
  `${kind} ${key}: not set -> ${value === null ? 'not set' : canonicalJson(value)} (loosens)`;
let nonces = 0;
const common = (o: Say): JsonObject => ({
  ...{ v: 1, epoch: o.epoch ?? EPOCH, expiresAt: START + (o.at ?? MINUTE) },
  ...{ deviceId: o.device ?? (o.by ?? phone).deviceId, nonce: `n${++nonces}` },
});

/** A line of a change. */
function rule(value: Json, o: Say = {}): PolicyRule {
  const { kind = 'thing_setting', key = MAIL, by = phone, version = 0 } = o;
  const diff = o.diff ?? lineOf(kind, key, value);
  const body = { ...common(o), kind: 'policy', pendingId: 'prp_1', diffDigest: sha256Hex(diff) };
  return { kind, key, value, signed: by.sign({ ...body, policyVersion: version }), diff };
}
function limit(
  ceilingMicro: number,
  at: number,
  o: { key?: string; run?: string; by?: Signer } = {},
): PolicyRule {
  const { key = 'day', run, by = phone } = o;
  const body = { ...common({ at, by }), kind: 'limit', limit: run === undefined ? key : 'run', ceilingMicro };
  return {
    ...{ kind: 'limit', key: run === undefined ? key : `run:${run}`, value: { ceilingMicro } },
    signed: by.sign({ ...body, ...(run === undefined ? {} : { runId: run }) }),
  };
}
/** The setting of a skill that stood on the card of a proposal. Its body names no version. */
function proposal(text: string, at: number): PolicyRule {
  const key = 'skill:shared/notes';
  const value = { enabled: true, digest: text };
  const diff = `${text}\n${lineOf('thing_setting', key, value)}`;
  const body = { ...common({ at }), kind: 'proposal', proposalId: `prp_${text}`, confirmReplace: false };
  return {
    kind: 'thing_setting',
    key,
    value,
    signed: phone.sign({ ...body, diffDigest: sha256Hex(diff) }),
    diff,
  };
}
/** The first right of a bot that the owner made with one approval. */
function newBot(
  decision: 'once' | 'never',
  o: { operation?: string; says?: string; key?: string; by?: Signer; at?: number } = {},
): PolicyRule {
  const { by = phone } = o;
  const text = 'A new bot: ada\nbot_permission ada.spaces: not set -> ["work"]';
  const action: ActionContent = {
    ...{ v: 1, tool: 'bot_admin', operation: o.operation ?? 'create', bot: 'primary', space: 'work' },
    ...{ machine: 'host', binding: 0, target: {}, payloadSha256: sha256Hex(text) },
  };
  const body = {
    ...common({ by, at: o.at ?? MINUTE }),
    kind: 'approval',
    actionId: 'act_1',
    digest: actionDigest(action),
    decision,
  };
  return {
    ...{ kind: 'bot_permission', key: o.key ?? 'ada.spaces', value: ['work'] },
    signed: by.sign({ ...body, policyVersion: 0 }),
    ...{ diff: o.says ?? text, action },
  };
}
/** What the daemon says of all that came before: the version of that moment, and these bodies. */
const until = (revision: number, ...rules: PolicyRule[]): SignedEarlier => ({
  ...{ epoch: EPOCH, revision, bodies: rules.map((r) => sha256Hex(r.signed.body)) },
});
const MODE: Say = { kind: 'bot_permission', key: 'ada.mode' };
const ALL_OF_ADA = { kind: 'bot_permission', key: 'ada.*' } as const;
const LOCAL: Say = { key: 'local_only.work' };
const local = { kind: 'thing_setting', key: 'local_only.work' } as const;
const spoiled = (r: PolicyRule, o: Partial<PolicyRule>): PolicyRule => ({ ...r, ...o });
const same = <T>(make: () => T, use: (made: T) => Step[]): Step[] => use(make());

const WHOM = '{"handle":"a@b.example"}';
const refusal = (key: string) => ({
  ...{ tool: 'mail', operation: 'send', bot: 'ada', subjectSha256: sha256Hex(`${key}\n${WHOM}`) },
});
const wordsTo = (whom: string): string =>
  `No longer "Never": ada may ask again for mail.send to ${whom} (loosens)`;
const WORDS = wordsTo(WHOM);
const gone = (key: string): string => wordsTo(`someone whose details are gone (${key})`);
const never = (key: string, at?: number): Step =>
  closed({ kind: 'denial', key, value: refusal(key) }, 'current', at);

const again: Say = { version: 1, kind: 'denial', key: 'act_4', at: 3 * MINUTE };

const CASES: Record<string, Step[]> = {
  'the newest counts, and again': same(
    () => [rule('allow', { version: 3 }), rule('block', { version: 5 })] as const,
    ([allow, block]) => [
      ...[seen(allow, 'current'), seen(allow, 'current'), seen(block, 'current'), seen(block, 'current')],
      seen(allow, 'old'),
    ],
  ),
  'another one of the same revision': [
    seen(rule('allow', { version: 3 }), 'current'),
    seen(rule('block', { version: 3 }), 'old'),
  ],
  'a removal, and then the rule of before': same(
    () => rule('allow', { version: 3 }),
    (allow) => [
      ...[seen(allow, 'current'), seen(rule(null, { version: 4 }), 'current'), seen(allow, 'old')],
      seen(rule('allow', { version: 5 }), 'current'),
    ],
  ),
  'a higher epoch, a lower one, and one too far ahead': [
    seen(rule('block', { version: 50 }), 'current'),
    seen(rule('allow', { version: 2, epoch: START / 1000 }), 'current'),
    seen(rule('allow', { version: 60 }), 'old'),
    seen(rule('allow', { version: 60, epoch: EPOCH - 1 }), 'refused'),
    seen(rule('allow', { version: 60, epoch: START / 1000 + 2 * 86_400 }), 'refused'),
  ],
  'limits go by the time of their signature': same(
    () => [limit(50, MINUTE), limit(10, MINUTE + 1)] as const,
    ([high, low]) => [
      ...[seen(high, 'current'), seen(low, 'current'), seen(high, 'old'), seen(low, 'current')],
      seen(limit(70, MINUTE + 1), 'old'),
      seen(spoiled(limit(5, MINUTE + 2), { value: { ceilingMicro: 6 } }), 'refused'),
      seen(spoiled(limit(5, MINUTE + 2), { key: 'month' }), 'refused'),
      seen(limit(5, 15 * MINUTE + 1), 'refused'),
      seen(limit(5, 365 * DAY), 'refused'),
      seen(limit(5, 15 * MINUTE), 'current'),
    ],
  ),
  'a raise for one run ends with the run': same(
    () => limit(50, MINUTE, { run: 'run_1' }),
    (raise) => [
      ...[seen(raise, 'current'), seen(raise, 'current', 29 * DAY), seen(raise, 'refused', 31 * DAY)],
      seen(limit(60, 31 * DAY + MINUTE, { run: 'run_1' }), 'current', 31 * DAY),
    ],
  ),
  'a proposal begins anew, once, and in its time': same(
    () => [proposal('a', MINUTE), proposal('b', MINUTE + 1)] as const,
    ([first, second]) => [
      ...[seen(first, 'current'), seen(first, 'current'), seen(second, 'current'), seen(first, 'old')],
      seen(rule(null, { version: 8, key: 'skill:shared/notes' }), 'current'),
      ...[seen(second, 'old'), seen(proposal('c', -2 * DAY), 'old'), seen(proposal('d', MINUTE), 'current')],
      seen(rule(null, { version: 8, key: 'skill:shared/notes' }), 'old'),
    ],
  ),
  'a proposal brings nothing but a skill': [
    seen(spoiled(proposal('a', MINUTE), { value: null }), 'refused'),
    seen(spoiled(proposal('a', MINUTE), { key: MAIL }), 'refused'),
  ],
  'a new bot by one approval': [
    seen(newBot('never'), 'refused'),
    seen(newBot('once', { operation: 'rename' }), 'refused'),
    seen(
      newBot('once', { says: 'A new bot: ada\nbot_permission ada.spaces: not set -> ["work"] ' }),
      'refused',
    ),
    seen(newBot('once', { key: 'adam.spaces' }), 'refused'),
    seen(newBot('once'), 'current'),
  ],
  'a key that has ended': [
    seen(rule('allow', { version: 1, by: laptop }), 'current'),
    { method: 'system.key_retired', params: { keyId: laptop.keyId }, answer: 'done' },
    seen(rule('block', { version: 2, by: laptop }), 'refused'),
    seen(rule('block', { version: 2 }), 'current'),
  ],
  'a device that has ended': [
    {
      ...{ method: 'system.device_revoked', answer: 'done' },
      params: { deviceId: laptop.deviceId, keyIds: [laptop.keyId] },
    },
    seen(rule('allow', { version: 1, by: laptop }), 'refused'),
  ],
  'only what the owner signed': [
    seen(rule('allow', { version: 1, by: stranger }), 'refused'),
    seen(rule('allow', { version: 1, device: laptop.deviceId }), 'refused'),
    seen(spoiled(rule('block', { version: 1 }), { value: 'allow' }), 'refused'),
    seen(spoiled(rule('allow', { version: 1 }), { key: '*/*/other.send' }), 'refused'),
    seen(spoiled(rule('allow', { version: 1 }), { diff: lineOf('thing_setting', MAIL, 'block') }), 'refused'),
    seen(rule('allow', { version: 1, kind: 'limit', key: 'day' }), 'refused'),
    seen(
      rule('allow', { version: 1, key: 'b', diff: `a line\n${lineOf('thing_setting', 'b', 'allow')}` }),
      'current',
    ),
  ],
  'a version that leaps': [
    seen(rule('block', { version: 5 }), 'current'),
    seen(rule('allow', { version: 6 + LEAP }), 'refused'),
    seen(rule('allow', { version: 2 ** 40 }), 'refused'),
    seen(rule('allow', { version: Number.MAX_SAFE_INTEGER - 1 }), 'refused'),
    seen(rule('allow', { version: 5 + LEAP }), 'current'),
  ],
  'closed without a signature': same(
    () => rule(false, { version: 3, key: 'local_only.work' }),
    (open) => [
      seen(open, 'current'),
      closed({ kind: 'thing_setting', key: 'local_only.work' }),
      closed({ kind: 'thing_setting', key: 'local_only.work' }),
      seen(open, 'old'),
      seen(rule(null, { version: 4, key: 'local_only.work' }), 'current'),
      closed({ kind: 'thing_setting', key: 'local_only.work' }),
      closed({ kind: 'thing_setting', key: 'local_only.home' }),
      seen(rule(false, { version: 1, key: 'local_only.home' }), 'current'),
      seen(rule(false, { version: 4, key: 'local_only.work' }), 'old'),
      seen(rule(false, { version: 5, key: 'local_only.work' }), 'current'),
    ],
  ),
  'a bot that is gone': same(
    () => ({
      mode: rule('ask', { version: 1, kind: 'bot_permission', key: 'ada.mode' }),
      spaces: rule(['work'], { version: 2, kind: 'bot_permission', key: 'ada.spaces' }),
      other: rule('ask', { version: 3, kind: 'bot_permission', key: 'adam.mode' }),
    }),
    ({ mode, spaces, other }) => [
      ...[mode, spaces, other].map((r) => seen(r, 'current')),
      closed({ kind: 'bot_permission', key: 'ada.*' }),
      ...[seen(mode, 'old'), seen(spaces, 'old'), seen(other, 'current')],
      seen(rule(['work'], { version: 4, kind: 'bot_permission', key: 'ada.spaces' }), 'current'),
    ],
  ),
  'a bot that is gone, and a right of it by a key that comes later': same(
    () => [rule('run_everything', { ...MODE, version: 3, by: late }), newBot('once', { by: late })] as const,
    ([mode, first]) => [
      ...[seen(mode, 'refused'), seen(first, 'refused')],
      closed({ ...ALL_OF_ADA, earlier: until(4, first) }),
      ...[nowKnown(seen(mode, 'old')), seen(first, 'old')],
      // Another bot with nearly this name, and what is signed after it.
      seen(rule('ask', { version: 1, by: late, kind: 'bot_permission', key: 'adam.mode' }), 'current'),
      seen(newBot('once', { by: late }), 'current'),
      seen(rule('ask', { ...MODE, version: 3 }), 'old'),
      seen(rule('ask', { ...MODE, version: 4 }), 'current'),
      ...[seen(mode, 'old'), seen(first, 'old')],
    ],
  ),
  'a rule that was closed, and one of before by a key that comes later': same(
    () => [rule(false, { ...LOCAL, version: 3, by: late }), limit(9, MINUTE, { by: late })] as const,
    ([open, high]) => [
      ...[seen(open, 'refused'), seen(high, 'refused')],
      closed({ ...local, earlier: until(4) }),
      closed({ kind: 'limit', key: 'day', earlier: until(START + MINUTE) }),
      ...[nowKnown(seen(open, 'old')), seen(high, 'old')],
      seen(limit(1, MINUTE + 1, { by: late }), 'current'),
      seen(rule(false, { ...LOCAL, version: 4, by: late }), 'current'),
      // A closing that is told once more takes nothing of its limit back.
      closed({ ...local, earlier: until(2) }),
      seen(rule(false, { ...LOCAL, version: 4 }), 'old'),
      seen(rule(false, { ...LOCAL, version: 5 }), 'current'),
    ],
  ),
  'what was signed before and never told goes with the next': same(
    () => [proposal('a', MINUTE), proposal('b', MINUTE + 1)] as const,
    ([first, second]) => [
      seen({ ...rule(null, { version: 5, key: first.key }), earlier: until(5, first) }, 'current'),
      seen(first, 'old'),
      seen({ ...second, earlier: until(9) }, 'current'),
      seen(rule(null, { version: 8, key: first.key }), 'old'),
      seen(rule(null, { version: 9, key: first.key }), 'current'),
      ...[seen(first, 'old'), seen(second, 'old')],
    ],
  ),
  'no closing shuts out what the owner signs later': [
    seen(rule('block', { version: 5 }), 'current'),
    ...[1, 2, 3].map(() => closed({ ...local, earlier: until(Number.MAX_SAFE_INTEGER) })),
    seen(rule(false, { ...LOCAL, version: 5 + LEAP }), 'old'),
    seen(rule(false, { ...LOCAL, version: 6 + LEAP }), 'current'),
    // Nobody has signed anything under this epoch yet.
    closed({ ...local, earlier: { ...until(9), epoch: START / 1000 } }),
    seen(rule(false, { ...LOCAL, version: 7 + LEAP }), 'current'),
    closed({ kind: 'limit', key: 'day', earlier: until(START + 365 * DAY) }),
    seen(limit(1, 16 * MINUTE), 'current', 2 * MINUTE),
  ],
  'a closing under a higher epoch': same(
    () => rule(false, { ...LOCAL, version: 2, epoch: START / 1000, by: late }),
    (open) => [
      ...[seen(rule(false, { ...LOCAL, version: 50 }), 'current'), seen(open, 'refused')],
      // The body itself is named, so it needs no number.
      closed({ ...local, earlier: { ...until(3, open), epoch: START / 1000 } }),
      nowKnown(seen(open, 'old')),
      seen(rule('block', { version: 1, epoch: START / 1000 }), 'current'),
      closed({ ...local, earlier: { ...until(3), epoch: START / 1000 } }),
      seen(rule(false, { ...LOCAL, version: 60 }), 'old'),
      seen(rule(false, { ...LOCAL, version: 2, epoch: START / 1000 }), 'old'),
      seen(rule(false, { ...LOCAL, version: 3, epoch: START / 1000 }), 'current'),
    ],
  ),
  'a closing that is told late, and what was signed after it': same(
    () => rule(false, { ...LOCAL, version: 4 }),
    (open) => [
      seen(open, 'current'),
      closed({ ...local, earlier: until(4) }),
      seen(open, 'current'),
      // It names the body itself, or a later moment.
      closed({ ...local, earlier: until(4, open) }),
      seen(open, 'old'),
      seen(rule(false, { ...LOCAL, version: 5 }), 'current'),
      closed({ ...local, earlier: until(6) }),
      seen(rule(false, { ...LOCAL, version: 5 }), 'old'),
    ],
  ),
  'no room for a closing, and a bot that is removed and comes back': same(
    () =>
      [
        rule('run_everything', { ...MODE, version: 2 }),
        { ...newBot('once'), earlier: until(4) },
        rule('ask', { ...MODE, version: 4 }),
      ] as const,
    ([before, first, mode]) => [
      seen(before, 'current'),
      closed({ ...ALL_OF_ADA, earlier: until(4, before) }, 'refused'),
      ...[seen(before, 'old'), seen(first, 'current'), seen(mode, 'current')],
      closed({ ...ALL_OF_ADA, earlier: until(4, before) }, 'refused'),
      // Also when a health check has run after the day of the first rights.
      ...[seen(first, 'current'), checked(seen(mode, 'current', 40 * DAY))],
      closed({ ...ALL_OF_ADA, earlier: until(4, before) }, 'refused'),
      ...[seen(first, 'current'), seen(mode, 'current'), seen(before, 'old')],
    ],
  ),
  'a name does not end while its rule is closed': same(
    () => rule(false, { ...LOCAL, version: 2, epoch: START / 1000, by: late }),
    (open) => [
      seen(open, 'refused'),
      closed({ ...local, earlier: { ...until(3, open), epoch: START / 1000 } }),
      ...[nowKnown(seen(open, 'old', 20 * DAY)), checked(seen(open, 'old', 32 * DAY))],
      seen(rule(false, { ...LOCAL, version: 3, epoch: START / 1000 }), 'current'),
      seen(open, 'old'),
    ],
  ),
  'names that have ended make room': same(
    () => newBot('once', { by: late, at: 400 * DAY + MINUTE }),
    (first) => [
      closed({ ...ALL_OF_ADA, earlier: until(4, first) }, 'current', 400 * DAY),
      nowKnown(seen(first, 'old')),
    ],
  ),
  'a raise for one run that was closed, and a health check': same(
    () => limit(50, MINUTE, { run: 'run_1', by: late }),
    (raise) => [
      seen(raise, 'refused'),
      closed({ kind: 'limit', key: 'run:run_1', earlier: until(START + MINUTE, raise) }),
      closed({ kind: 'limit', key: 'run:run_2', earlier: until(START + MINUTE) }),
      nowKnown(checked(seen(raise, 'old', DAY))),
      seen(limit(50, MINUTE, { run: 'run_2', by: late }), 'old'),
      checked(seen(raise, 'refused', 40 * DAY)),
    ],
  ),
  'a folder that was closed, and a refusal for good': [
    closed({ kind: 'folder', key: 'fld_1' }),
    closed({ kind: 'denial', key: 'act_2' }, 'refused'),
    ...[never('act_1'), never('act_1')],
    seen(rule(null, { version: 1, kind: 'denial', key: 'act_1', diff: `${WORDS}!` }), 'refused'),
    seen(rule(true, { version: 1, kind: 'denial', key: 'act_1', diff: WORDS }), 'refused'),
    seen(rule(null, { version: 1, kind: 'denial', key: 'act_1', diff: WORDS }), 'current'),
    never('act_3', 2 * MINUTE),
    seen(rule(null, { version: 1, kind: 'denial', key: 'act_3', diff: WORDS }), 'refused'),
    seen(rule(null, { version: 1, kind: 'denial', key: 'act_3', diff: WORDS, at: 3 * MINUTE }), 'current'),
    // Xinu Host holds a digest alone, so it knows somebody else, and the words for one whose details a purge took.
    never('act_4'),
    seen(rule(null, { ...again, diff: wordsTo('{"handle":"b@b.example"}') }), 'refused'),
    seen(rule(null, { ...again, diff: gone('act_1') }), 'refused'),
    seen(rule(null, { ...again, diff: gone('act_4') }), 'current'),
  ],
};

/** What fills a list before the case begins: so many closings, each with so many names. They are not in `known`. */
const FILLS: Record<string, Fill> = {
  'no room for a closing, and a bot that is removed and comes back': { rules: 2000, names: 0 },
  'names that have ended make room': { rules: 32, names: 64 },
};
const cases = Object.entries(CASES).map(([name, steps]) => {
  const memory = new HostMemory();
  for (const s of [phone, laptop]) memory.trust(s, EPOCH);
  let now = 0;
  memory.now = () => START + now;
  const filled = FILLS[name];
  if (filled !== undefined) fill(memory, EPOCH, filled);
  return {
    ...{ name, ...(filled === undefined ? {} : { fill: filled }) },
    steps: steps.map(({ method, at, learns, prunes, params, answer }, i) => {
      now = at ?? now;
      if (learns) memory.trust(late, EPOCH);
      if (prunes) memory.prune();
      let said: Answer = 'done';
      if (method === 'system.policy_seen') said = memory.seen(params as unknown as PolicyRule);
      else if (method === 'system.policy_closed') said = memory.closed(params as unknown as PolicyClosed);
      else memory.hear(method, params);
      if (said !== answer) throw new Error(`${name}, step ${i}: ${said} and not ${answer}`);
      return {
        ...{ method, ...(at === undefined ? {} : { at }), ...(learns ? { learns } : {}) },
        ...{ ...(prunes ? { prunes } : {}), params },
        ...(answer === 'done' ? {} : { verdict: answer }),
        known: knownIn(memory.known()),
      };
    }),
  };
});
const keysOf = ({ deviceId, keyId, pub }: Signer) => ({ deviceId, keyId, pub });
const script = {
  about:
    'Made by make-rules-script.ts. One script of signed rules for Xinu Host and for its twin in the tests of the daemon. Each case begins with a memory that knows the two keys. `at`: milliseconds after the start, from this step on. `learns`: from this step on it knows the key `late` too. `prunes`: its health check runs before this step. `fill`: before the first step so many rules `fill.<n>` are closed, each naming so many bodies, the digests of `<n>-<i>`; `known` leaves them out.',
  ...{ start: START, epoch: EPOCH, keys: [phone, laptop].map(keysOf), late: keysOf(late) },
  cases,
};
writeFileSync(join(import.meta.dirname, 'rules.json'), `${JSON.stringify(script, null, 2)}\n`);
