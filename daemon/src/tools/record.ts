import type { Json, JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import type { RunContext } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { MAX_RESULT_CHARS, cutResult, textLength, wholeText } from './cut.ts';
import { NONE, resultLabels } from './labels.ts';
import type { CallLimits } from './limits.ts';
import { type Outcome, called, refused } from './outcome.ts';
import { type StoredCall, type StoredResult, jsonBlob } from './stored.ts';
import type { Called, LabelStore, Operation, ToolWait } from './types.ts';
import type { Tools } from './registry.ts';

FAULT: defineFaultPoints('tools', ['before_park_commit', 'after_park_commit']);

/** A call on its way, with its step. */
export interface At {
  ctx: RunContext;
  callId: string;
  stepId: string;
  name: string;
  operation: string;
  args: Json;
  /** The blob that the step holds now. */
  blob: string | null;
  /** The step is of an earlier turn, or the engine has closed it already. */
  old: boolean;
  limits: CallLimits;
  /** Goes into what is stored next. */
  late?: StoredCall['late'];
  /** The files that the step keeps with its result. */
  holds?: string[];
}

export interface RecordParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  redactor: () => Redactor;
  labels: LabelStore;
  tools: Pick<Tools, 'all'>;
}

/** Writes what a tool step holds: the call while it waits, then its result. */
export class StepRecords {
  readonly #p: RecordParts;

  constructor(p: RecordParts) {
    this.#p = p;
  }

  of(at: At): StoredCall {
    const { callId, name, operation, args } = at;
    return { v: 1, callId, call: { name, operation, args } };
  }

  /** The call once it has ended. Nothing starts from it again, so it keeps no secret and nothing that its tool forgets. */
  over(at: At): StoredCall {
    const whole = this.of(at);
    // The model has read that it still waits, and it does.
    if (at.late === 'waiting') return whole;
    const { tools, redactor, log } = this.#p;
    const forgets = tools.all().find((t) => t.name === at.name)?.forgets ?? [];
    const { args } = whole.call;
    try {
      if (!isObject(args))
        return { ...whole, call: { ...whole.call, args: redactor().redactJson(args, 'store').value } };
      const left = forgets.filter((name) => Object.hasOwn(args, name));
      const rest = Object.fromEntries(Object.entries(args).filter(([name]) => !left.includes(name)));
      const { value } = redactor().redactJson(rest, 'store');
      return { ...whole, call: { ...whole.call, args: value, ...(left.length === 0 ? {} : { left }) } };
    } catch (e) {
      log().error('tools.redact', e, { step: at.stepId });
      return { ...whole, call: { ...whole.call, args: {}, left: isObject(args) ? Object.keys(args) : [] } };
    }
  }

  /** Notes the call before anything can come of it, so that a crash leaves enough to go on. */
  pend(at: At): void {
    const { labels } = this.#p.labels.read(at.ctx.run.threadId);
    at.ctx.commit((t) => this.replace(t, at, { ...this.of(at), ...lateOf(at) }, labels));
  }
  replace(t: Tx, at: At, value: StoredCall, labels: Labels): void {
    const blob = jsonBlob(this.#p.blobs(), value, { origin: 'agent', labels });
    if (blob.sha256 === at.blob) return;
    blob.put(t);
    if (at.blob !== null) this.#p.blobs().dropRef(t, at.blob);
    t.prepare('UPDATE steps SET result_blob = ? WHERE id = ?').run([blob.sha256, at.stepId]);
    at.blob = blob.sha256;
  }

  /** Keeps what a tool waits for, with the labels of what it has brought. A second time changes nothing. */
  park(at: At, op: Operation | null, given: Outcome, wait: ToolWait): Called {
    // An action that waits is known by its step, which was noted before it was proposed.
    if (given.ours === true) return { ...given, wait, stepId: at.stepId };
    const { out, flags } = this.#cleaned(at, op, given);
    const { labels } = this.#p.labels.read(at.ctx.run.threadId);
    const value = { ...this.of(at), wait, ...lateOf(at) };
    FAULT: fault('before_park_commit');
    at.ctx.commit((t) => {
      this.replace(t, at, value, unionLabels(labels, flags));
      this.#mark(t, at, flags);
    });
    FAULT: fault('after_park_commit');
    return { ...called(at.stepId, { ...out, isError: out.isError === true, labels: flags }), wait };
  }

  /** Without secrets, and with the labels that it has (rules 21 to 23). */
  #cleaned(at: At, op: Operation | null, given: Outcome): { out: Outcome; flags: Labels } {
    const { log, redactor } = this.#p;
    let out = given;
    try {
      const { value } = redactor().redactJson(out.content, 'store');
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
    const origin = (out.origin as string | undefined) === undefined ? 'untrusted' : out.origin;
    const long =
      textLength(out.content) > (op?.maxChars ?? MAX_RESULT_CHARS)
        ? new TextEncoder().encode(wholeText(out.content))
        : null;
    const full = long === null ? undefined : sha256Hex(long);
    const holds = [...(full === undefined ? [] : [full]), ...this.#pictures(out)];
    const result: StoredResult = {
      content: full === undefined ? out.content : cutResult(out.content, full),
      ...{ isError: out.isError === true, origin, labels: flags },
      ...(out.code === undefined ? {} : { code: out.code }),
      ...(out.unsupported === undefined ? {} : { unsupported: out.unsupported }),
      ...(full === undefined ? {} : { full }),
      ...(holds.length === 0 ? {} : { holds }),
    };
    const value: StoredCall = { ...this.over(at), result, ...lateOf(at) };
    const blob = jsonBlob(blobs(), value, { origin, labels: flags });
    const keep = (t: Tx): void => {
      if (long !== null) blobs().putIn(t, long, { mediaType: 'text/plain', origin, labels: flags });
      for (const sha256 of holds) blobs().addRef(t, sha256);
      if (blob.sha256 !== at.blob) {
        blob.put(t);
        if (at.blob !== null) blobs().dropRef(t, at.blob);
      }
      this.#mark(t, at, flags);
    };
    const status = out.code === undefined ? 'done' : 'failed';
    if (at.old)
      at.ctx.commit((t) => {
        keep(t);
        t.prepare(
          'UPDATE steps SET status = ?, result_blob = ?, ended_at = ifnull(ended_at, ?) WHERE id = ?',
        ).run([status, blob.sha256, this.#p.clock.now(), at.stepId]);
      });
    else at.ctx.endStep(at.stepId, { status, resultBlob: blob.sha256 }, keep);
    at.blob = blob.sha256;
    if (holds.length > 0) at.holds = holds;
    return called(at.stepId, result);
  }

  /** The pictures in a result that are files here, each once: nothing else keeps one that a tool has just made. */
  #pictures({ content }: Outcome): string[] {
    const named = [...new Set(content.flatMap((b) => (b.type === 'image' ? [b.blob] : [])))];
    if (named.length === 0) return named;
    return this.#p.store().readTx((r) => {
      const there = r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?');
      return named.filter((sha256) => there.get([sha256]) !== undefined);
    });
  }
}

const lateOf = ({ late }: At): Pick<StoredCall, 'late'> => (late === undefined ? {} : { late });
const isObject = (v: Json): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
