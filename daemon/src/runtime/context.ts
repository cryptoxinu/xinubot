import type { Labels } from '@xinu/proto';
import { ENTRY } from '../capture/mark.ts';
import { XinuError } from '../errors.ts';
import type { ModelRef } from '../models/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { type JsonBlob, type StoredCall, jsonBlob, readJson } from '../tools/stored.ts';
import {
  type Entry,
  bare,
  has,
  hasState,
  isAsk,
  withoutNamed,
  withoutRefused,
  withoutState,
  withoutVolatile,
  workIn,
} from './history.ts';
import { wasStopped } from '../engine/links.ts';
import { unheardOf } from '../engine/unheard.ts';
import { refusedRuns } from './input.ts';
import { hasPicture, seenOnce } from './pictures.ts';
import type { Session } from './session.ts';

/** What the blob of a model step holds. It is written before the request, and again with the answer. */
export interface StoredStep {
  v: 2;
  sessionId: string;
  /** The model that answered; before that, null. */
  ref: ModelRef | null;
  /** What this step added to the conversation. */
  input: Entry[];
  /** The last event whose message of the owner is in the conversation. */
  through: number;
  /** What stands from this step on in the place of pictures that were seen before it, by blob. */
  notes?: Record<string, string>;
  /** No entry before this step had a volatile text any more when it was sent. */
  alone?: true;
  /** Null: no answer came, or none that counts. */
  output: Entry | null;
  /** Why the answer ended. It is kept with it, so that a crash changes nothing of what follows from it. */
  reason?: EndReason;
  /** No part of the conversation: a turn that saves notes, one that writes the log of a compaction, or one that looks at pictures. */
  aside?: 'flush' | 'log' | 'picture';
  /** What the estimate said of the whole request, and what the provider did. */
  size?: { estimate: number; reported: number };
  /** The whole of each text that was cut in this step, which has a reference to it. */
  holds?: string[];
  /** A model has turned the order down (R-547). Its words are in no conversation, so the step reads as unanswered. */
  declined?: { by: DeclinedBy; verdict: Verdict | null };
  /** The detail of this conversation has expired (R-274). Of its steps there is only this one, and `through` of it. */
  expired?: true;
}
export const expired = (sessionId: string, through: number): StoredStep => ({
  ...{ v: 2, sessionId, ref: null, input: [], through, output: null, expired: true },
});
export type EndReason = 'end' | 'tool_calls' | 'length' | 'refused';
/** Whether the provider ended the answer as refused, or the words of the answer say so. */
export type DeclinedBy = 'provider' | 'words';
/** What a model says about an answer. `harm`: the order is on the one list of what a bot turns down (R-547, point 7). */
export type Verdict = 'declined' | 'harm' | 'missing' | 'rule' | 'failed' | 'done';

/** A tool step that followed a model step. `stored` is null for one that ended before it could note anything. */
export interface ToolStep {
  id: string;
  stored: StoredCall | null;
}
/** The newest step of the conversation. */
export interface Tail {
  runId: string;
  /** The owner has stopped its run. */
  stopped: boolean;
  step: StoredStep;
  tools: ToolStep[];
}

/** A model step of a session. `at`: its end, else its start. */
interface SessionStep {
  runId: string;
  at: number;
  stopped: boolean;
  step: StoredStep;
}

/**
 * Longer than a provider keeps a cache. After such a pause the whole context is written anew in any case, so the
 * volatile texts of the runs before, which stay in their places until then, are left out from there on.
 */
const COLD_MS = 10 * 60_000;

/** The same model through the same sign-in: provider state, caches and limits do not cross from one to another. */
export const sameModel = (a: ModelRef | null, b: ModelRef | null): boolean =>
  a !== null && b !== null && a.provider === b.provider && a.model === b.model && a.profile === b.profile;
/** Each entry once, where it stands first. */
export const unique = (chain: readonly ModelRef[]): ModelRef[] =>
  chain.filter((r, i) => chain.findIndex((x) => sameModel(x, r)) === i);
/** It ended its turn: with an answer, or with a refusal that was looked at and kept. One that nobody has judged has no reason. */
export const isAnswered = ({ reason }: Pick<StoredStep, 'reason'>): boolean =>
  reason === 'end' || reason === 'refused';
/** A blob that a purge has taken, or that has expired. */
export const isGone = (e: unknown): boolean => e instanceof XinuError && e.code === 'not_found';
/** Its time was over. Whatever else is left of the conversation may still be used. */
export const hasExpired = (e: unknown): boolean =>
  isGone(e) && (e as XinuError).details?.['reason'] === EXPIRED;
const EXPIRED = 'expired';

/**
 * Sets the marks of a request: up to the first a provider has written its cache already, as an earlier request that was
 * answered had one there over the same bytes, so it is found again however much has come since. The second is where the
 * next request will look. Neither stands behind a picture that is about to go.
 */
export function marked(entries: readonly Entry[], ...at: number[]): Entry[] {
  const picture = entries.findIndex(hasPicture);
  const marks = new Set(at.map((i) => (picture < 0 ? i : Math.min(i, picture - 1))));
  return entries.map((e, i) => {
    if ((e.mark === true) === marks.has(i)) return e;
    const seen = e.seen === true ? { seen: true as const } : {};
    return { ...bare(e), ...seen, ...(marks.has(i) ? { mark: true } : {}) };
  });
}

/**
 * Whether the last thing that the model did was to have code teach, and code has answered the owner: then there is
 * nothing left for it to say. What a turn handler wrote before the first request (`also`) answers a part of the message
 * only, and the model still owes the rest.
 */
export const isAnsweredByCode = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM messages m JOIN steps s ON s.run_id = m.run_id
       WHERE m.run_id = ?1 AND m.role = 'bot' AND m.origin = 'system'
         AND m.n > (SELECT max(n) FROM messages WHERE run_id = ?1 AND role = 'owner')
         AND s.id = (SELECT id FROM steps WHERE run_id = ?1 AND kind = 'tool' ORDER BY n DESC LIMIT 1)
         AND s.tool = 'skill' AND s.operation = 'teach' AND m.created_at >= s.started_at LIMIT 1`,
    )
    .get([runId]) !== undefined || hasEntryLine(r, runId);

/** The same of an entry that code has told in its line: the last call wrote it, and the owner said nothing since. */
const hasEntryLine = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM cards c JOIN steps s ON s.run_id = c.run_id
       WHERE c.run_id = ?1 AND c.kind = 'notice' AND json_extract(c.body, '$.code') = '${ENTRY}'
         AND s.id = (SELECT id FROM steps WHERE run_id = ?1 AND kind = 'tool' ORDER BY n DESC LIMIT 1)
         AND c.created_at >= s.started_at
         AND c.created_at >= (SELECT max(created_at) FROM messages WHERE run_id = ?1 AND role = 'owner') LIMIT 1`,
    )
    .get([runId]) !== undefined;

/**
 * What follows from an answer that made no call: a question that is asked once in a row, or nothing. It is read from
 * what is stored, so it is the same after a crash.
 */
export function goesOn(
  { output, reason }: Pick<StoredStep, 'output' | 'reason'>,
  asked: Entry | undefined,
  attended: boolean,
): 'nudge' | 'go_on' | 'empty' | null {
  const was = (kind: 'nudge' | 'go_on'): boolean => asked !== undefined && has(asked, kind);
  if (output === null && attended) return was('nudge') ? 'empty' : 'nudge';
  return reason === 'length' && !was('go_on') ? 'go_on' : null;
}

type Reader = Pick<Tx, 'prepare'>;

/** The conversation without what was for one model alone that never answered it (R-736), but for `mine`. */
export function withoutOthers(r: Reader, entries: readonly Entry[], mine: readonly string[]): Entry[] {
  const named = entries.flatMap((e) => (e.named === undefined || mine.includes(e.named) ? [] : [e.named]));
  return withoutNamed(entries, unheardOf(r, named));
}

/** Reads the conversation of a session back from its steps, in their order. */
export class Contexts {
  readonly #clock: Clock;
  readonly #store: () => Store;
  readonly #blobs: () => BlobStore;
  readonly #redactor: (() => Redactor) | undefined;

  constructor(clock: Clock, store: () => Store, blobs: () => BlobStore, redactor?: () => Redactor) {
    this.#clock = clock;
    this.#store = store;
    this.#blobs = blobs;
    this.#redactor = redactor;
  }

  /** A run may have in its memory what went into the vault since, and that is not written down again. */
  blob(step: StoredStep, labels: Labels, thread: string): JsonBlob {
    const kept = this.#redactor?.().withoutWithheld(step, { thread, inMemory: true }) ?? step;
    return jsonBlob(this.#blobs(), kept, { origin: 'agent', labels });
  }
  /** Puts another blob in the place of the one that a step holds now. */
  swap(t: Tx, stepId: string, to: JsonBlob): void {
    const now = t.prepare('SELECT result_blob FROM steps WHERE id = ?').get([stepId])?.['result_blob'];
    const from = typeof now === 'string' ? now : null;
    if (from === to.sha256) return;
    to.put(t);
    if (from !== null) this.#blobs().dropRef(t, from);
    t.prepare('UPDATE steps SET result_blob = ? WHERE id = ?').run([to.sha256, stepId]);
  }

  /**
   * The conversation of the session. Provider state stays only in the answers of this run since its last change of model
   * (rule 5). The entry up to which a provider has what it was sent carries a mark. `mine`: the messages that the run
   * answers. Of the others none is there that was for one model alone and that this one never answered (R-736).
   */
  async load(session: Session, runId: string, mine: readonly string[] = []): Promise<Entry[]> {
    const steps = await this.#steps(session);
    const last = steps.at(-1);
    let kept = steps.length;
    for (; kept > 0; kept--) {
      const s = steps[kept - 1];
      if (s?.runId !== runId) break;
      if (s.step.ref !== null && !sameModel(s.step.ref, last?.step.ref ?? null)) break;
    }
    const cold = last !== undefined && last.runId !== runId && this.#clock.now() - last.at > COLD_MS;
    const alone = cold ? steps.length : steps.findLastIndex(({ step }) => step.alone === true);

    const history: Entry[] = [...(session.opening?.entries ?? [])];
    let mark = -1;
    /** A state that went out with a request of this run is left out now, so what follows reads otherwise. */
    let changed = false;
    /** The first picture that still stands there, and whether a model has answered since. */
    let picture = history.findIndex(hasPicture);
    let answered = false;
    for (const [i, { runId: of, stopped, step }] of steps.entries()) {
      if (steps[i - 1]?.runId !== of || i === kept) changed = false;
      if (picture >= 0 && answered) {
        const rest = history.splice(picture);
        history.push(...seenOnce(rest, (blob) => step.notes?.[blob]));
        picture = -1;
      }
      const about = stopped ? { stopped: true as const } : {};
      const input = step.input.map((e) => ({ ...(i < alone ? withoutVolatile(e) : e), ...about }));
      const shown = input.findIndex(hasPicture);
      if (picture < 0 && shown >= 0) picture = history.length + shown;
      history.push(...input);
      const { ref, output } = step;
      if (ref !== null) {
        if (!changed) mark = picture < 0 ? history.length - 1 : Math.min(history.length - 1, picture - 1);
        if (picture >= 0)
          for (let k = picture; k < history.length; k++)
            history[k] = { ...(history[k] as Entry), seen: true };
      }
      answered = ref !== null;
      if (output === null) continue;
      if (i < kept && hasState(output)) changed = true;
      history.push({ ...(i >= kept ? output : withoutState(output)), ...about });
    }
    const runs = [...new Set(history.flatMap((e) => (e.run === undefined ? [] : [e.run])))];
    return this.#store().readTx((r) =>
      withoutOthers(r, withoutRefused(marked(history, mark), refusedRuns(r, runs)), mine),
    );
  }

  /** The texts of every answer of a run that is a part of the conversation, oldest first. */
  async said(runId: string): Promise<string[][]> {
    const rows = this.#store().readTx((r) =>
      r
        .prepare(
          'SELECT result_blob FROM steps WHERE run_id = ? AND session_id IS NOT NULL AND result_blob IS NOT NULL ORDER BY n',
        )
        .all([runId]),
    );
    const all: string[][] = [];
    for (const row of rows) {
      const step = await this.#read(String(row['result_blob']));
      const texts = step?.output?.parts.flatMap(({ block: b }) => (b.type === 'text' ? [b.text] : [])) ?? [];
      if (texts.some((x) => x.trim() !== '')) all.push(texts);
    }
    return all;
  }

  /** One step as it is kept now, with its blob. Null: a purge has taken it. */
  async step(stepId: string): Promise<{ blob: string; step: StoredStep } | null> {
    const row = this.#store().readTx((r) =>
      r.prepare('SELECT result_blob FROM steps WHERE id = ?').get([stepId]),
    );
    const blob = row?.['result_blob'];
    const step = typeof blob === 'string' ? await this.#read(blob) : null;
    return step === null ? null : { blob: String(blob), step };
  }
  /**
   * Takes back the words of a step that was kept already, so that it reads as unanswered. The calls that a plan's program
   * made in it stay with what they brought, as that work is done. False: the step is not as it was, as a purge can have
   * been there, or the vault: what `step` still holds is then not written down again.
   */
  takeBack(
    t: Tx,
    { stepId, blob, step, thread }: { stepId: string; blob: string; step: StoredStep; thread: string },
    declined: NonNullable<StoredStep['declined']>,
    labels: Labels,
  ): boolean {
    const now = t.prepare('SELECT result_blob FROM steps WHERE id = ?').get([stepId])?.['result_blob'];
    if (now !== blob) return false;
    const unanswered: StoredStep = { ...step, ref: null, output: workIn(step.output), declined };
    delete unanswered.reason;
    delete unanswered.size;
    this.swap(t, stepId, this.blob(unanswered, labels, thread));
    return true;
  }

  /** Every call of a run that is still kept, oldest first. */
  async calls(runId: string): Promise<{ stepId: string; stored: StoredCall }[]> {
    const rows = this.#store().readTx((r) =>
      r
        .prepare("SELECT id, result_blob FROM steps WHERE run_id = ? AND kind = 'tool' ORDER BY n")
        .all([runId]),
    );
    const all = await Promise.all(
      rows.map(async (s) => ({ stepId: String(s['id']), stored: await this.#call(s['result_blob']) })),
    );
    return all.flatMap(({ stepId, stored }) => (stored === null ? [] : [{ stepId, stored }]));
  }

  /**
   * The newest step of the conversation since the last reset, with the tool steps after it. A compaction may have ended
   * its session since.
   */
  async tail(threadId: string): Promise<Tail | null> {
    const found = this.#store().readTx((r) => {
      const step = newestStep(r, threadId);
      if (step === undefined) return null;
      const after = r
        .prepare('SELECT id, kind, result_blob FROM steps WHERE run_id = ? AND n > ? ORDER BY n')
        .all([step['run_id'] as string, step['n'] as number]);
      // Those behind a turn aside belong to it alone.
      const end = after.findIndex((s) => s['kind'] !== 'tool');
      return { step, tools: end < 0 ? after : after.slice(0, end) };
    });
    if (found === null) return null;
    const { step: row, tools } = found;
    const step = await this.#read(String(row['result_blob']));
    return {
      runId: String(row['run_id']),
      stopped: wasStopped({ state: row['state'], reason: row['state_reason'] }),
      // Of one that a purge has taken there is only that it was.
      step: step ?? {
        ...{ v: 2, sessionId: '', ref: null, input: [], output: null },
        through: Number(row['input_seq']),
      },
      tools: await Promise.all(
        tools.map(async (s) => ({ id: String(s['id']), stored: await this.#call(s['result_blob']) })),
      ),
    };
  }

  /** The calls that a run made in this leg before it was over, oldest first, as far as they are still there. */
  async callsOfLeg(runId: string, leg: number): Promise<StoredCall[]> {
    const rows = this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT result_blob FROM (SELECT kind, result_blob, n FROM steps WHERE run_id = ?1 AND leg = ?2 ORDER BY n
             LIMIT ifnull((SELECT steps FROM run_legs WHERE run_id = ?1 AND leg = ?2), -1))
           WHERE kind = 'tool' ORDER BY n`,
        )
        .all([runId, leg]),
    );
    const all = await Promise.all(rows.map((s) => this.#call(s['result_blob'])));
    return all.flatMap((c) => (c === null ? [] : [c]));
  }

  /** How many inputs of a run stand behind its last answer that ended a turn: nobody has answered them yet. */
  async open(runId: string): Promise<number> {
    const rows = this.#store().readTx((r) =>
      r
        .prepare(
          'SELECT result_blob FROM steps WHERE run_id = ? AND session_id IS NOT NULL AND result_blob IS NOT NULL ORDER BY n DESC',
        )
        .all([runId]),
    );
    let open = 0;
    for (const row of rows) {
      const step = await this.#read(String(row['result_blob']));
      if (step !== null && isAnswered(step)) break;
      open += step?.input.filter(isAsk).length ?? 0;
    }
    return open;
  }

  /** Null: a purge has taken it. */
  async #read(blob: string): Promise<StoredStep | null> {
    try {
      return await this.#stored(blob);
    } catch (e) {
      if (isGone(e)) return null;
      throw e;
    }
  }
  async #stored(blob: string): Promise<StoredStep> {
    return versioned(await readJson<StoredStep>(this.#blobs(), blob));
  }
  async #call(blob: unknown): Promise<StoredCall | null> {
    if (typeof blob !== 'string') return null;
    try {
      return await readJson<StoredCall>(this.#blobs(), blob);
    } catch (e) {
      if (isGone(e)) return null;
      throw e;
    }
  }

  async #steps(session: Session): Promise<SessionStep[]> {
    const rows = this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT s.run_id, s.result_blob, ifnull(s.ended_at, s.started_at) AS at, r.state, r.state_reason
           FROM steps s JOIN runs r ON r.id = s.run_id WHERE s.session_id = ? ORDER BY s.id`,
        )
        .all([session.id]),
    );
    const steps: SessionStep[] = [];
    for (const row of rows) {
      const step = await this.#stored(String(row['result_blob']));
      if (step.expired === true)
        throw new XinuError('not_found', 'the steps of this session have expired', { reason: EXPIRED });
      steps.push({
        ...{ runId: String(row['run_id']), at: Number(row['at']), step },
        stopped: wasStopped({ state: row['state'], reason: row['state_reason'] }),
      });
    }
    return steps;
  }
}

/** The newest model step of the conversation: it walks back from the open session to one that has a step. */
const newestStep = (r: Reader, threadId: string) =>
  r
    .prepare(
      `SELECT s.run_id, s.n, s.result_blob, r.state, r.state_reason, r.input_seq
       FROM steps s JOIN runs r ON r.id = s.run_id
       WHERE s.id = (
         SELECT (SELECT max(x.id) FROM steps x WHERE x.session_id = o.id) FROM sessions o
         WHERE o.thread_id = ?1 AND EXISTS (SELECT 1 FROM steps x WHERE x.session_id = o.id)
           AND o.from_seq = (SELECT c.from_seq FROM sessions c WHERE c.thread_id = ?1 ORDER BY c.session_no DESC LIMIT 1)
         ORDER BY o.session_no DESC LIMIT 1)`,
    )
    .get([threadId]);

/** What an earlier build wrote says too little of itself, so it counts as gone. */
export function versioned<T extends { v: number }>(stored: T): T {
  if ((stored as { v: number }).v !== 2) throw new XinuError('not_found', 'this is of an earlier build');
  return stored;
}
