import type { Json, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { RunContext } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import { MAX_RESULT_CHARS, cutResult, textLength, wholeText } from './cut.ts';
import { NONE, resultLabels } from './labels.ts';
import type { CallLimits } from './limits.ts';
import { type Outcome, called, refused } from './outcome.ts';
import { type StoredCall, type StoredResult, jsonBlob } from './stored.ts';
import type { Called, LabelStore, Operation, ToolWait } from './types.ts';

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
    return { v: 1, callId, call: { name, operation, args } };
  }

  /** Notes the call before anything can come of it, so that a crash leaves enough to go on. */
  pend(at: At, wait?: ToolWait): void {
    const value = {
      ...this.of(at),
      ...(wait === undefined ? {} : { wait }),
      ...(at.late === undefined ? {} : { late: at.late }),
    };
    const { labels } = this.#p.labels.read(at.ctx.run.threadId);
    at.ctx.commit((t) => this.replace(t, at, value, labels));
  }
  replace(t: Tx, at: At, value: StoredCall, labels: Labels): void {
    const blob = jsonBlob(this.#p.blobs(), value, { origin: 'agent', labels });
    if (blob.sha256 === at.blob) return;
    blob.put(t);
    if (at.blob !== null) this.#p.blobs().dropRef(t, at.blob);
    t.prepare('UPDATE steps SET result_blob = ? WHERE id = ?').run([blob.sha256, at.stepId]);
    at.blob = blob.sha256;
  }

  /** An action that waits is known by its step, which was noted before it was proposed. */
  park(at: At, out: Outcome, wait: ToolWait): Called {
    if (out.ours !== true) this.pend(at, wait);
    return { ...out, wait, stepId: at.stepId };
  }

  /** Takes the secrets out, cuts what is long, and keeps it with its labels before the model sees it (rules 21 to 23). */
  close(at: At, op: Operation | null, given: Outcome): Called {
    const { blobs, labels, log, redactor } = this.#p;
    let out = given;
    try {
      const { value } = redactor().redactJson(out.content, 'store');
      out = { ...out, content: value as unknown as Outcome['content'] };
    } catch (e) {
      log().error('tools.redact', e, { step: at.stepId });
      out = refused('tool_failed', 'the result could not be checked for secrets, so it was dropped');
    }
    const flags = out.ours === true || op === null ? NONE : resultLabels(op, out, at.name);
    const origin = (out.origin as string | undefined) === undefined ? 'untrusted' : out.origin;
    const long =
      textLength(out.content) > MAX_RESULT_CHARS ? new TextEncoder().encode(wholeText(out.content)) : null;
    const full = long === null ? undefined : sha256Hex(long);
    const result: StoredResult = {
      content: full === undefined ? out.content : cutResult(out.content, full),
      ...{ isError: out.isError === true, origin, labels: flags },
      ...(out.code === undefined ? {} : { code: out.code }),
      ...(out.unsupported === undefined ? {} : { unsupported: out.unsupported }),
      ...(full === undefined ? {} : { full }),
    };
    const value: StoredCall = { ...this.of(at), result, ...(at.late === undefined ? {} : { late: at.late }) };
    const blob = jsonBlob(blobs(), value, { origin, labels: flags });
    const keep = (t: Tx): void => {
      if (long !== null && full !== undefined) {
        blobs().putIn(t, long, { mediaType: 'text/plain', origin, labels: flags });
        blobs().addRef(t, full);
      }
      if (blob.sha256 !== at.blob) {
        blob.put(t);
        if (at.blob !== null) blobs().dropRef(t, at.blob);
      }
      t.prepare('UPDATE steps SET labels = ? WHERE id = ?').run([JSON.stringify(flags), at.stepId]);
      labels.add(t, at.ctx.run.threadId, flags, at.stepId);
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
    return called(at.stepId, result);
  }
}
