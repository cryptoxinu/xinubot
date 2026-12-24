import type { Json, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import type { RunContext } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { MAX_RESULT_CHARS, cutResult, textLength, wholeText } from './cut.ts';
import { NONE, resultLabels } from './labels.ts';
import type { CallLimits } from './limits.ts';
import { type Outcome, called, refused } from './outcome.ts';
import { type JsonBlob, type StoredCall, type StoredResult, jsonBlob } from './stored.ts';
import type { Called, LabelStore, Operation, ToolWait } from './types.ts';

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
}

export interface RecordParts {
  clock: Clock;
  log: () => Logger;
  blobs: () => BlobStore;
  redactor: () => Redactor;
  labels: LabelStore;
}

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

  /** Notes the call before anything can come of it, so that a crash leaves enough to go on. */
  pend(at: At): void {
    const { labels } = this.#p.labels.read(at.ctx.run.threadId);
    at.ctx.commit((t) => this.replace(t, at, { ...this.of(at), ...lateOf(at) }, labels));
  }
  replace(t: Tx, at: At, value: StoredCall, labels: Labels): void {
    this.#swap(t, at, jsonBlob(this.#p.blobs(), value, { origin: 'agent', labels }));
  }
  #swap(t: Tx, { stepId }: At, blob: JsonBlob): void {
    const now = t.prepare('SELECT result_blob FROM steps WHERE id = ?').get([stepId])?.['result_blob'];
    if (blob.sha256 === now) return;
    blob.put(t);
    if (typeof now === 'string') this.#p.blobs().dropRef(t, now);
    t.prepare('UPDATE steps SET result_blob = ? WHERE id = ?').run([blob.sha256, stepId]);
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
    const origin = (out.origin as string | undefined) === undefined ? 'untrusted' : out.origin;
    const long =
      textLength(out.content) > (op?.maxChars ?? MAX_RESULT_CHARS)
        ? new TextEncoder().encode(wholeText(out.content))
        : null;
    const full = long === null ? undefined : sha256Hex(long);
    const result: StoredResult = {
      content: full === undefined ? out.content : cutResult(out.content, full),
      ...{ isError: out.isError === true, origin, labels: flags },
      ...(out.code === undefined ? {} : { code: out.code }),
      ...(out.unsupported === undefined ? {} : { unsupported: out.unsupported }),
      ...(full === undefined ? {} : { full }),
    };
    const value: StoredCall = { ...this.of(at), result, ...lateOf(at) };
    const blob = jsonBlob(blobs(), value, { origin, labels: flags });
    const keep = (t: Tx): void => {
      if (long !== null && full !== undefined) {
        blobs().putIn(t, long, { mediaType: 'text/plain', origin, labels: flags });
        blobs().addRef(t, full);
      }
      this.#swap(t, at, blob);
      this.#mark(t, at, flags);
    };
    const status = out.code === undefined ? 'done' : 'failed';
    if (at.old)
      at.ctx.commit((t) => {
        keep(t);
        t.prepare('UPDATE steps SET status = ?, ended_at = ifnull(ended_at, ?) WHERE id = ?').run([
          ...[status, this.#p.clock.now(), at.stepId],
        ]);
      });
    else at.ctx.endStep(at.stepId, { status }, keep);
    return called(at.stepId, result);
  }
}

const lateOf = ({ late }: At): Pick<StoredCall, 'late'> => (late === undefined ? {} : { late });
