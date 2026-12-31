import type { CardKind, Json, JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { LeaseLost, type RunContext } from '../engine/types.ts';
import type { IdPrefix } from '../ids.ts';
import type { Logger } from '../log.ts';
import { cameBack, workStands } from '../policy/onward.ts';
import type { ProposedAction } from '../policy/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import { noteFiles } from '../store/file-records.ts';
import type { BlobStore, CardContent, Store, Tx } from '../store/index.ts';
import { threadOfRun } from '../store/talks.ts';
import { unionLabels } from '../store/tx.ts';
import { TOOL_CALL } from './call.ts';
import { MAX_RESULT_CHARS, cutResult, textLength, wholeText } from './cut.ts';
import { NONE, resultLabels } from './labels.ts';
import type { CallLimits } from './limits.ts';
import type { CardsOfCall } from './bot-cards.ts';
import { type Outcome, called, cardOf, refused, targetOf } from './outcome.ts';
import { type JsonBlob, type MadeCard, type StoredCall, type StoredResult, jsonBlob } from './stored.ts';
import type { Tools } from './registry.ts';
import type { Called, LabelStore, Operation, ToolResult, ToolWait, Unsupported } from './types.ts';
import type { VaultUsePort } from '../vault/use/port.ts';
import { askedOf, noteWish } from './wish/rows.ts';

FAULT: defineFaultPoints('tools', ['before_park_commit', 'after_park_commit']);

/** A call on its way, with its step. */
export interface At {
  ctx: RunContext;
  callId: string;
  stepId: string;
  name: string;
  operation: string;
  args: Json;
  /** The step is of an earlier turn, or the engine has closed it already. */
  old: boolean;
  limits: CallLimits;
  /** Goes into what is stored next. */
  late?: StoredCall['late'];
  /** The files that the step keeps with its result. */
  holds?: string[];
  /** The cards that this call has waited for. */
  asked?: string[];
  /** Those that it has made in this go, and those that a crash has left of the go before it. */
  made?: MadeCard[];
  left?: MadeCard[];
  /** What was judged. Not of an effect that has a row of its own, which says itself how it ended. */
  judged?: ProposedAction;
}

export interface RecordParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  redactor: () => Redactor;
  labels: LabelStore;
  tools: Pick<Tools, 'all'>;
  newId: (p: IdPrefix) => string;
  vaultUse?: () => Pick<VaultUsePort, 'holds'> | null;
}

/** The cards that wait for the owner. One of them that nobody waits for takes no answer. */
const ASKS: ReadonlySet<CardKind> = new Set(['question', 'files', 'screen_help', 'secret_form']);
const digestOf = ({ kind, body }: CardContent): string => sha256Hex(JSON.stringify([kind, body]));

/** Writes what a tool step holds: the call while it waits, then its result. */
export class StepRecords {
  readonly #p: RecordParts;

  constructor(p: RecordParts) {
    this.#p = p;
  }

  of(at: At): StoredCall {
    const { callId, name, operation, args } = at;
    // The words that went into the vault meanwhile, also by this very call.
    return this.#p
      .redactor()
      .withoutWithheld(
        { v: 1, callId, call: { name, operation, args } },
        { thread: at.ctx.run.threadId, inMemory: true },
      );
  }

  /** The call once it has ended. Nothing starts from it again, so it keeps no secret and nothing that its tool forgets. */
  over(at: At): StoredCall {
    const whole = this.of(at);
    // The model has read that it still waits, and it does.
    return at.late === 'waiting'
      ? whole
      : { ...whole, call: this.#spent(whole.call, at.stepId, at.ctx.run.threadId) };
  }
  #spent(call: StoredCall['call'], stepId: string, thread: string | null): StoredCall['call'] {
    const { tools, redactor, log } = this.#p;
    const { args } = call;
    try {
      const { rest, left } = without(args, forgottenBy(tools)(call.name));
      // Under their own name, so that every field of them is looked at.
      const { value } = redactor().redactJson({ args: rest }, 'store', { thread, inMemory: true });
      return { ...call, ...(value as { args: Json }), ...(left.length === 0 ? {} : { left }) };
    } catch (e) {
      log().error('tools.redact', e, { step: stepId });
      return { ...call, args: {}, left: isObject(args) ? Object.keys(args) : [] };
    }
  }

  /** Of a run that ends: a call that still waited goes on no more, so that it is over as any other. */
  endOf(t: Tx, runId: string): void {
    const rows = t
      .prepare(
        `SELECT id, result_blob, labels FROM steps s WHERE run_id = ? AND kind = 'tool' AND result_blob IS NOT NULL
           AND (status IN ('started', 'interrupted') OR EXISTS (SELECT 1 FROM actions a WHERE a.step_id = s.id))`,
      )
      .all([runId]);
    const thread = threadOfRun(t, runId);
    for (const row of rows) {
      const [stepId, blob] = [String(row['id']), String(row['result_blob'])];
      const bytes = this.#p.blobs().readNow(blob);
      if (bytes === null) continue;
      const stored = JSON.parse(new TextDecoder().decode(bytes)) as StoredCall;
      if (stored.result !== undefined && stored.late !== 'waiting') continue;
      const labels = JSON.parse(String(row['labels'])) as Labels;
      this.replace(t, { stepId }, { ...stored, call: this.#spent(stored.call, stepId, thread) }, labels);
    }
  }

  /** Notes the call before anything can come of it, so that a crash leaves enough to go on. */
  pend(at: At, inputStarted = false): void {
    const { labels } = this.#p.labels.read(at.ctx.run.threadId);
    at.ctx.commit((t) =>
      this.replace(
        t,
        at,
        { ...this.of(at), ...lateOf(at), ...(inputStarted ? { inputStarted: true as const } : {}) },
        labels,
      ),
    );
  }

  /**
   * The cards of a call, each known by its place and its digest. A call that waited goes on from its last wait after a
   * crash, and comes by the same cards again: one that says the same is the same card, with whatever the owner has said
   * on it, and one that says something else is asked anew.
   */
  cardsOf(at: At): CardsOfCall {
    return {
      again: (t, content) => {
        const made = at.made ?? [];
        const there = at.left?.[made.length];
        if (there === undefined) return null;
        if (there.digest === digestOf(content) && stateOf(t, there.id) !== null) {
          at.made = [...made, there];
          return there.id;
        }
        this.withdraw(t, at.left?.slice(made.length) ?? []);
        at.left = [];
        return null;
      },
      keep: (t, id, content) => {
        // A first go is not done again, so of its cards only those matter that somebody might still answer.
        if (!at.old && !ASKS.has(content.kind)) return;
        at.made = [...(at.made ?? []), { id, digest: digestOf(content) }];
        const { labels } = this.#p.labels.read(at.ctx.run.threadId);
        this.replace(t, at, { ...(this.#kept(t, at) ?? this.of(at)), made: at.made }, labels);
      },
    };
  }
  /** What the step holds now, which somebody may have cleaned since this call read it. */
  #kept(t: Tx, { stepId }: At): StoredCall | null {
    const blob = t.prepare('SELECT result_blob FROM steps WHERE id = ?').get([stepId])?.['result_blob'];
    const bytes = typeof blob === 'string' ? this.#p.blobs().readNow(blob) : null;
    return bytes === null ? null : (JSON.parse(new TextDecoder().decode(bytes)) as StoredCall);
  }
  /** Nobody waits for these any more. */
  withdraw(t: Tx, cards: readonly MadeCard[]): void {
    for (const { id } of cards) {
      const kind = t.prepare("SELECT kind FROM cards WHERE id = ? AND state = 'open'").get([id])?.['kind'];
      if (ASKS.has(kind as CardKind)) t.updateCard(id, { state: 'superseded' });
    }
  }

  replace(t: Tx, at: Pick<At, 'stepId'>, value: StoredCall, labels: Labels): void {
    this.#swap(t, at, jsonBlob(this.#p.blobs(), value, { origin: 'agent', labels }));
  }
  #swap(t: Tx, { stepId }: Pick<At, 'stepId'>, blob: JsonBlob): void {
    const now = t.prepare('SELECT result_blob FROM steps WHERE id = ?').get([stepId])?.['result_blob'];
    if (blob.sha256 === now) return;
    blob.put(t);
    if (typeof now === 'string') this.#p.blobs().dropRef(t, now);
    t.prepare('UPDATE steps SET result_blob = ? WHERE id = ?').run([blob.sha256, stepId]);
  }

  /** Keeps what a tool waits for, with the labels of what it has brought. A second time changes nothing. */
  park(at: At, op: Operation | null, given: Outcome, wait: ToolWait): Called {
    // An action that waits is known by its step, which was noted before it was proposed. A call that has not begun has none.
    if (given.ours === true && wait.needs !== 'owner_takeover') return { ...given, wait, stepId: at.stepId };
    const { out, flags } = this.#cleaned(at, op, given);
    const { labels } = this.#p.labels.read(at.ctx.run.threadId);
    const value = { ...this.of(at), ...waitOf(at, wait), ...lateOf(at) };
    FAULT: fault('before_park_commit');
    at.ctx.commit((t) => {
      this.replace(t, at, value, unionLabels(labels, flags));
      this.#mark(t, at, flags);
    });
    FAULT: fault('after_park_commit');
    return { ...called(at.stepId, { ...out, isError: out.isError === true, labels: flags }), wait };
  }

  /**
   * Keeps the result in the transaction of what it tells of (`ToolContext.commit`). `close` or `park` then finds the same
   * thing written, and after a crash the call counts as answered.
   */
  together(at: At, op: Operation, fn: (t: Tx) => ToolResult): ToolResult {
    const { labels } = this.#p.labels.read(at.ctx.run.threadId);
    // Xinu Host looks for what this work was given only after this transaction, and then `close` writes the rest.
    const isUnread = this.#p.vaultUse?.()?.holds(at.ctx.run) === true;
    let given: ToolResult | null = null;
    at.ctx.commit((t) => {
      const { out, flags } = this.#cleaned(at, op, fn(t));
      const { wait } = out;
      const kept =
        wait === undefined
          ? { ...this.over(at), result: resultOf(isUnread ? { ...out, content: UNREAD } : out, flags) }
          : { ...this.of(at), ...waitOf(at, wait) };
      const own = wait === undefined ? flags : unionLabels(labels, flags);
      this.replace(t, at, { ...kept, ...lateOf(at) }, own);
      this.#mark(t, at, flags);
      given = out;
    });
    if (given === null) throw new LeaseLost();
    return given;
  }

  /** Without secrets, and with the labels that it has (rules 21 to 23). */
  #cleaned(at: At, op: Operation | null, given: Outcome): { out: Outcome; flags: Labels } {
    const { log, redactor } = this.#p;
    let out = given;
    try {
      const { value } = redactor().redactJson(out.content, 'store', { thread: at.ctx.run.threadId });
      out = { ...out, content: value as unknown as Outcome['content'] };
    } catch (e) {
      log().error('tools.redact', e, { step: at.stepId });
      out = refused('tool_failed', 'the result could not be checked for secrets, so it was dropped');
    }
    return { out, flags: out.ours === true || op === null ? NONE : resultLabels(op, out, at.name) };
  }

  #mark(t: Tx, at: At, flags: Labels): void {
    t.prepare('UPDATE steps SET labels = ? WHERE id = ?').run([JSON.stringify(flags), at.stepId]);
    this.#p.labels.add(t, at.ctx.run.threadId, flags, at.stepId);
  }

  /** Cuts what is long, and keeps the result with its labels before the model sees it (rules 21 to 23). */
  close(at: At, op: Operation | null, given: Outcome): Called {
    const { blobs } = this.#p;
    const { out, flags } = this.#cleaned(at, op, given);
    const long =
      textLength(out.content) > (op?.maxChars ?? MAX_RESULT_CHARS)
        ? new TextEncoder().encode(wholeText(out.content))
        : null;
    const full = long === null ? undefined : sha256Hex(long);
    const holds = [...(full === undefined ? [] : [full]), ...this.#files(out)];
    const whole = resultOf(out, flags);
    const { origin } = whole;
    let result: StoredResult = {
      ...whole,
      ...(full === undefined ? {} : { content: cutResult(out.content, full), full }),
      ...(holds.length === 0 ? {} : { holds }),
    };
    const over = { ...this.over(at), ...lateOf(at) };
    const keep = (t: Tx): void => {
      if (long !== null) blobs().putIn(t, long, { mediaType: 'text/plain', origin, labels: flags });
      for (const sha256 of holds) blobs().addRef(t, sha256);
      // What this conversation knows of them. Whoever has the same bytes knows them by a record of its own.
      noteFiles(t, {
        ...{ holder: at.stepId, threadId: at.ctx.run.threadId, files: holds },
        ...{ origin, labels: flags },
      });
      if (at.judged !== undefined) this.#came(t, at, at.judged, out);
      const stands = this.#stands(t, at);
      if (stands !== null) result = { ...result, stands };
      const value: StoredCall = { ...over, result };
      this.#swap(t, at, jsonBlob(blobs(), value, { origin, labels: flags }));
      this.#mark(t, at, flags);
      if (out.unsupported !== undefined) this.#wish(t, at, out.unsupported);
    };
    // No place for it now is no failure: five parts asked for at once must not end the run (rule 6 of the engine).
    const status = out.code === undefined || out.code === 'lease_limit' ? 'done' : 'failed';
    if (at.old)
      at.ctx.commit((t) => {
        keep(t);
        t.prepare('UPDATE steps SET status = ?, ended_at = ifnull(ended_at, ?) WHERE id = ?').run([
          ...[status, this.#p.clock.now(), at.stepId],
        ]);
      });
    else at.ctx.endStep(at.stepId, { status }, keep);
    if (holds.length > 0) at.holds = holds;
    return called(at.stepId, result);
  }

  /** What was asked for and is not built, with the end of the call that asked for it: once, whatever happens in between. */
  #wish(t: Tx, at: At, why: Unsupported): void {
    const { clock, tools, newId } = this.#p;
    const asked = askedOf(tools.all(), at.name, at.operation);
    noteWish(t, { threadId: at.ctx.run.threadId, asked, why, now: clock.now(), newId });
  }

  /** The step ends all the same when that cannot be written down. */
  #came(t: Tx, at: At, judged: ProposedAction, out: Outcome): void {
    const { clock, log } = this.#p;
    // It was stopped, or never began.
    if (out.isError === true && out.code === undefined && out.ours === true) return;
    const code = out.code === undefined ? {} : { code: out.code };
    const came = out.isError === true ? ({ is: 'failed', ...code } as const) : ({ is: 'done' } as const);
    try {
      t.savepoint(() => {
        cameBack(t, judged, came, out.reached, clock.now());
      });
    } catch (e) {
      log().error('tools.came', e, { step: at.stepId });
    }
  }

  #stands(t: Tx, at: At): string | null {
    const { clock, log } = this.#p;
    try {
      return t.savepoint(() => workStands(t, at.ctx.run.id, clock.now()));
    } catch (e) {
      log().error('tools.stands', e, { step: at.stepId });
      return null;
    }
  }

  /** The pictures and files that a result names and that are here, each once: nothing else keeps what a tool has just made. */
  #files({ content, files = [] }: Outcome): string[] {
    const named = [...new Set([...content.flatMap((b) => (b.type === 'image' ? [b.blob] : [])), ...files])];
    if (named.length === 0) return named;
    return this.#p.store().readTx((r) => {
      const there = r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?');
      return named.filter((sha256) => there.get([sha256]) !== undefined);
    });
  }
}

const resultOf = (out: Outcome, labels: Labels): StoredResult => ({
  ...{ content: out.content, isError: out.isError === true, labels },
  origin: (out.origin as string | undefined) === undefined ? 'untrusted' : out.origin,
  ...(out.code === undefined ? {} : { code: out.code }),
  ...(out.unsupported === undefined ? {} : { unsupported: out.unsupported }),
  ...(out.ends === true && out.isError !== true ? { ends: true as const } : {}),
});
const stateOf = (t: Tx, cardId: string): unknown =>
  t.prepare('SELECT state FROM cards WHERE id = ?').get([cardId])?.['state'] ?? null;
function waitOf(at: At, wait: ToolWait): Pick<StoredCall, 'wait' | 'asked'> {
  const { asked = [] } = at;
  if ('cards' in wait) return { wait, asked: [...new Set([...asked, ...wait.cards])] };
  const card = cardOf(wait);
  const all = card === undefined || asked.at(-1) === card ? asked : [...asked, card];
  return { wait, ...(all.length === 0 ? {} : { asked: all }) };
}
const UNREAD: Outcome['content'] = [
  {
    type: 'text',
    text: '[it was done; its result was held back, as a login of the owner was used in this work]',
  },
];
const lateOf = ({ late }: At): Pick<StoredCall, 'late'> => (late === undefined ? {} : { late });
const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The arguments that the tool of this name forgets. */
export const forgottenBy =
  (tools: Pick<Tools, 'all'>) =>
  (name: string): readonly string[] =>
    tools.all().find((t) => t.name === name)?.forgets ?? [];

function without(args: Json, forgets: readonly string[]): { rest: Json; left: string[] } {
  if (!isObject(args)) return { rest: args, left: [] };
  const left = forgets.filter((name) => Object.hasOwn(args, name));
  return { rest: Object.fromEntries(Object.entries(args).filter(([name]) => !left.includes(name))), left };
}

/** What a model wrote to make a call, without what its tool forgets. Null: that is all of it. */
export function spentArgs(
  name: string,
  args: Json,
  forgets: (name: string) => readonly string[],
): Json | null {
  if (name !== TOOL_CALL) {
    const { rest, left } = without(args, forgets(name));
    return left.length === 0 ? null : rest;
  }
  const inner = targetOf(name, args);
  const { rest, left } = without(inner.args, forgets(inner.name));
  return left.length === 0 || !isObject(args) ? null : { ...args, args: rest };
}
