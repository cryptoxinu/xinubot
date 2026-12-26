import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Json, JsonObject } from '@xinu/proto';
import { defineFaultPoints, fault } from '../../engine/fault.ts';
import { isClosedSpace } from '../../engine/registry.ts';
import { type Reader, isPaused } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { SecretCarrier } from '../../gateway/ports.ts';
import type { SecretSource } from '../../models/types.ts';
import type { Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import type { AutomationId, Trigger } from '../automation.ts';
import type { Fire, TriggerHost } from '../module.ts';
import { judge } from '../right.ts';
import { announce, findAutomation } from '../rows.ts';
import { labelsFrom, leavesOf, prefixOf, watchOf } from './kinds.ts';
import type { SourceName, TriggerSource } from './port.ts';
import { type Watched, watchedBy } from './rows.ts';

FAULT: defineFaultPoints('hooks', ['before_hook_fire', 'after_hook_fire', 'amid_hook_key']);

type Hook = Extract<Trigger, { kind: 'webhook' }>;

/** The names of the headers: when it was sent, which delivery it is, and the signature over both and the body. */
export const HOOK_HEADERS = ['X-Xinu-Timestamp', 'X-Xinu-Delivery', 'X-Xinu-Signature'] as const;
/** So far may the clock of the caller be from ours. */
const LEEWAY_MS = 300_000;
const MINUTE = 60_000;
const MOST_A_MINUTE = 30;
/** A body that is nested deeper is handed over as the text that it is. */
const MOST_DEPTH = 64;

/** What stands before the body and is looked at first. */
export interface HookHead {
  timestamp: string;
  delivery: string;
  signature: Buffer;
}
export interface HookReply {
  status: number;
  body: JsonObject;
}
/** One answer for a hook that is not there, a wrong signature and an old time, so that it tells nobody which it was. */
export const NOT_ACCEPTED: HookReply = {
  status: 401,
  body: { code: 'unauthenticated', message: 'this call is not accepted' },
};
const LATER: HookReply = { status: 503, body: { code: 'paused', message: 'nothing is taken now' } };
const TOO_MANY: HookReply = {
  status: 429,
  body: { code: 'conflict', message: `more than ${MOST_A_MINUTE} calls in a minute` },
};

/** Null when one of them is missing, is not what it should be, or is too old. */
export function headOf(get: (name: string) => string | undefined, now: number): HookHead | null {
  const [timestamp = '', delivery = '', signed = ''] = HOOK_HEADERS.map(get);
  if (!/^\d{1,12}$/.test(timestamp) || !/^[\w-]{1,128}$/.test(delivery) || !/^v1=[0-9a-f]{64}$/.test(signed))
    return null;
  if (Math.abs(now - Number(timestamp) * 1000) > LEEWAY_MS) return null;
  return { timestamp, delivery, signature: Buffer.from(signed.slice(3), 'hex') };
}
export const signatureOf = (
  key: string,
  { timestamp, delivery }: Pick<HookHead, 'timestamp' | 'delivery'>,
  body: Uint8Array,
): Buffer => createHmac('sha256', key).update(`${timestamp}.${delivery}.`).update(body).digest();

const sourceName = (hook: string): SourceName => `webhook:${hook}`;
const secretName = (hook: string): string => `hook.${hook}`;
const isSame = (a: AutomationId, b: AutomationId): boolean => a.bot === b.bot && a.slug === b.slug;

// Whose the key is that Xinu Host keeps under the name of a hook. A restore leaves these rows out, as it does the keys.
const ROW = 'account_id = ? AND stream = ?';
const rowOf = (hook: string): string[] => [`hook:${hook}`, 'key'];
function keyedBy(r: Reader, hook: string): AutomationId | null {
  const row = r.prepare(`SELECT position FROM cursors WHERE ${ROW}`).get(rowOf(hook));
  return row === undefined ? null : (JSON.parse(String(row['position'])) as AutomationId);
}
/** Who is started by it: the one that has its key, and without a key the one that had the name first. */
function holderOf(r: Reader, hook: string): Watched | null {
  const all = watchedBy(r, sourceName(hook));
  const own = keyedBy(r, hook);
  return all.find((w) => own !== null && isSame(w, own)) ?? all[0] ?? null;
}

/** The hooks that start this one while it is switched on. */
export const hooksOf = (r: Reader, id: AutomationId): { hook: string; hasKey: boolean }[] =>
  r
    .prepare(
      "SELECT source FROM watches WHERE bot = ? AND automation = ? AND source LIKE 'webhook:%' ORDER BY member",
    )
    .all([id.bot, id.slug])
    .map((row) => {
      const hook = String(row['source']).slice('webhook:'.length);
      const own = keyedBy(r, hook);
      return { hook, hasKey: own !== null && isSame(own, id) };
    });
/** One that is held counts, as its caller is told to come later. One that is switched off keeps its row and its key. */
export const hasHooks = (r: Reader): boolean =>
  r
    .prepare(
      `SELECT 1 FROM watches w JOIN automations a ON a.bot = w.bot AND a.slug = w.automation
       WHERE w.source LIKE 'webhook:%' AND a.enabled = 1 LIMIT 1`,
    )
    .get([]) !== undefined;

/** Nobody looks for a call: it comes. Its row says who is called, and one name belongs to one automation. */
export const hookSource: TriggerSource<Hook> = {
  everyMinutes: () => null,
  check(r, { bot, slug, a, trigger: { hook } }) {
    const field = { field: 'trigger.hook' };
    if (leavesOf(a.trigger).filter((t) => t.kind === 'webhook' && t.hook === hook).length > 1)
      throw new XinuError('invalid_argument', 'the same hook stands there twice', field);
    const holder = holderOf(r, hook);
    if (holder !== null && !isSame(holder, { bot, slug }))
      throw new XinuError(
        'invalid_argument',
        `the hook “${hook}” starts another automation already: give this one another name`,
        field,
      );
  },
  begin: () => ({}),
  poll: () => Promise.resolve({ firings: [], state: {} }),
};

/** Takes the calls of other programs, and makes the keys that they sign with (rules 41, 42 and 62). */
export class Hooks {
  readonly #p: {
    host: () => TriggerHost;
    fire: () => Fire;
    secrets: () => { get: SecretSource['get']; put: SecretCarrier['put'] };
  };
  readonly #making = new Set<string>();

  constructor(p: {
    host: () => TriggerHost;
    fire: () => Fire;
    secrets: () => { get: SecretSource['get']; put: SecretCarrier['put'] };
  }) {
    this.#p = p;
  }

  async take(hook: string, head: HookHead, body: Buffer): Promise<HookReply> {
    let key: string | null;
    try {
      key = await this.#p.secrets().get(secretName(hook));
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'not_found') {
        this.#p.host().p.log().error('hooks.key', e);
        return LATER;
      }
      key = null;
    }
    // One without a key is worked out as well, so that both take as long.
    const own = signatureOf(key ?? randomBytes(32).toString('base64url'), head, body);
    if (!timingSafeEqual(own, head.signature) || key === null) return NOT_ACCEPTED;
    const { p } = this.#p.host();
    FAULT: fault('before_hook_fire');
    const reply = p.store().tx((t) => this.#fired(t, hook, head, body));
    FAULT: fault('after_hook_fire');
    return reply;
  }

  #fired(t: Tx, hook: string, { delivery }: HookHead, body: Buffer): HookReply {
    const { p, outcomes } = this.#p.host();
    const w = holderOf(t, hook);
    const own = keyedBy(t, hook);
    const s = w === null ? null : findAutomation(t, w);
    // The key of one that has ended counts for no other one.
    if (w === null || s === null || own === null || !isSame(w, own)) return NOT_ACCEPTED;
    const found = (): HookReply | null => {
      const row = t
        .prepare(
          `SELECT id FROM occurrences WHERE bot = ?1 AND automation = ?2
             AND (trigger_key = 'h:' || ?3 OR trigger_key GLOB 'm[0-9]:h:' || ?3)`,
        )
        .get([w.bot, w.slug, delivery]);
      return row === undefined ? null : { status: 202, body: { occurrenceId: String(row['id']) } };
    };
    // Told once more what was told before, whatever has become of it since.
    const before = found();
    if (before !== null) return before;
    if (isPaused(t) || isClosedSpace(s.space)) return LATER;
    const j = judge(p, t, s);
    if (!j.ok) {
      outcomes.refused(t, s, j.why, j.digest);
      return LATER;
    }
    const now = p.clock.now();
    const { n } = t
      .prepare(
        `SELECT count(*) AS n FROM occurrences WHERE bot = ? AND automation = ? AND created_at > ? AND created_at <= ?
           AND (trigger_key LIKE 'h:%' OR trigger_key GLOB 'm[0-9]:h:*')`,
      )
      .get([w.bot, w.slug, now - MINUTE, now]) as { n: number };
    if (n >= MOST_A_MINUTE) return TOO_MANY;
    const trigger = leavesOf(j.a.trigger)[w.member] ?? { kind: 'webhook' as const, hook };
    this.#p.fire()(t, w, {
      key: `${prefixOf(j.a.trigger, w.member)}h:${delivery}`,
      event: { hook, delivery, at: now, body: saidIn(body) },
      labels: labelsFrom(w.source, watchOf(w, j.a, w.member, trigger), NONE),
    });
    return found() ?? LATER;
  }

  /** Another key for this hook. The one before counts for nothing from now on. */
  async newKey(id: AutomationId, hook: string): Promise<string> {
    const store = this.#p.host().p.store();
    const isHis = (r: Reader): boolean => {
      const holder = holderOf(r, hook);
      return holder !== null && isSame(holder, id);
    };
    if (!store.readTx(isHis))
      throw new XinuError('conflict', 'this hook starts nothing now', { reason: 'not_now' });
    if (this.#making.has(hook))
      throw new XinuError('conflict', 'another key is being made', { reason: 'not_now' });
    this.#making.add(hook);
    try {
      // Until the new one is told, none is there: an end in between leaves a hook that asks for a key.
      store.tx((t) => void t.prepare(`DELETE FROM cursors WHERE ${ROW}`).run(rowOf(hook)));
      const key = randomBytes(32).toString('base64url');
      await this.#p.secrets().put(secretName(hook), key);
      FAULT: fault('amid_hook_key');
      store.tx((t) => {
        if (!isHis(t)) throw new XinuError('conflict', 'this hook starts nothing now', { reason: 'not_now' });
        t.prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)').run([
          ...rowOf(hook),
          JSON.stringify({ bot: id.bot, slug: id.slug }),
          this.#p.host().p.clock.now(),
        ]);
        announce(t, id);
      });
      return key;
    } finally {
      this.#making.delete(hook);
    }
  }
}

/** JSON as what it says, and anything else as its text. */
function saidIn(body: Buffer): Json {
  const text = body.toString('utf8');
  try {
    const said = JSON.parse(text) as Json;
    return isWithin(said, MOST_DEPTH) ? said : text;
  } catch {
    return text;
  }
}
const isWithin = (v: Json, depth: number): boolean =>
  typeof v !== 'object' || v === null || (depth > 0 && Object.values(v).every((x) => isWithin(x, depth - 1)));
