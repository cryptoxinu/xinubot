import { randomUUID } from 'node:crypto';
import type { Labels } from '@xinu/proto';
import type { Budget } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { ContextPolicy, ModelRef } from '../models/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { BlobStore } from '../store/index.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { unionLabels } from '../store/tx.ts';
import { readBlob } from '../tools/stored.ts';
import type { PictureDesk } from './desk.ts';
import type { PictureIndex } from './index.ts';
import { faultOf, isBare, isEnough, noteText, secretsOf } from './note.ts';
import { lookedAt, parted } from './reader.ts';
import type { PictureRows } from './rows.ts';
import { type SeeingParts, ableModels, chosenEyes, seeingModels } from './seeing.ts';
import {
  PER_DAY,
  type ChosenEyes,
  type Glimpse,
  type ModelCopy,
  type PictureNote,
  type PicturePlace,
  type PictureState,
  type Pictures,
  type PlacedPicture,
} from './types.ts';

/** How long an answer waits for all of its pictures. While the Mac does not even begin it waits less. */
const ALL_MS = 90_000;
/** Of an answer, what is kept as said about the picture that it answers to. */
const SAID_CHARS = 2_000;

export interface ServiceParts extends SeeingParts {
  clock: Clock;
  log: () => Logger;
  redactor: () => Redactor;
  budget: () => Budget;
  blobs: () => BlobStore;
  rows: PictureRows;
  desk: PictureDesk;
  index: PictureIndex;
  /** The labels of what a conversation has read so far. */
  labels: (threadId: string) => Labels;
}
export const nameOf = (r: Pick<ModelRef, 'provider' | 'model'>): string => `${r.provider}/${r.model}`;

/** Why no model looks, for a bot to say. */
export const NO_EYES: Readonly<Record<'no_model' | 'not_allowed', string>> = {
  no_model: 'none of the models here that can see pictures is available',
  not_allowed: 'the rules of this space let no model that can see pictures have this content',
};
export const NO_ROOM = `the ${PER_DAY} looks of a day in this space are used up. It can be looked at tomorrow`;

/** What the quick reader alone has seen is not read. */
const read = (n: PictureNote | null): PictureNote | null => (n?.careful === true ? n : null);

/** What the conversation and the tools ask of pictures (L48b). */
export class PictureService implements Pictures {
  readonly #p: ServiceParts;
  /** The pictures that a model is looking at now and that are kept nowhere, by the name that stands in the request. */
  readonly #passing = new Map<string, Uint8Array>();

  constructor(p: ServiceParts) {
    this.#p = p;
  }

  async modelCopy(blob: string, page = 0): Promise<ModelCopy> {
    const note = await this.#p.desk.within(ALL_MS, blob, page);
    if (note?.careful !== true)
      throw new XinuError('timeout', 'this Mac is busy, so the picture is not read yet');
    if (note.fault !== undefined)
      throw new XinuError(note.fault, `the picture cannot be read: ${faultOf(note)}`);
    if (note.hides.length > 0 || note.copy === undefined)
      throw new XinuError('policy_blocked', `the picture shows ${secretsOf(note)}, so no model may see it`);
    return note.copy;
  }

  async note(blob: string, page = 0): Promise<PictureNote | { pending: true }> {
    const note = await this.#p.desk.within(ALL_MS, blob, page, 'words');
    return note?.careful === true ? note : { pending: true };
  }

  seeing(
    policy: ContextPolicy,
    at: { bot: string; threadId: string; space: string },
  ): Promise<ModelRef[] | { none: 'no_model' | 'not_allowed' }> {
    return seeingModels(this.#p, policy, at);
  }

  chosen(
    policy: ContextPolicy,
    at: { bot: string; threadId: string; space: string },
    answering: ModelRef,
  ): ChosenEyes | null {
    return chosenEyes(this.#p, policy, at, answering);
  }

  attachmentNote(blob: string, threadId?: string): string {
    const { labels, rows } = this.#p;
    const ref = threadId === undefined ? null : rows.findIn(blob, threadId);
    const able =
      ref?.state === 'no_model' && threadId !== undefined
        ? ableModels(this.#p, contextPolicy(labels(threadId), ref.space)).map(nameOf)
        : [];
    return noteText(blob, rows.note(blob), ref, [...new Set(able)]);
  }

  async admit(
    pictures: readonly PlacedPicture[],
    at: PicturePlace,
    signal: AbortSignal,
  ): Promise<Set<string>> {
    const { clock, desk, index, log, rows } = this.#p;
    const shown = new Set<string>();
    const until = clock.elapsed() + ALL_MS;
    let isLate = false;
    const notes: PictureNote[] = [];
    for (const { blob, labels } of pictures) {
      if (signal.aborted) break;
      try {
        const ref = rows.refer({ blob, labels }, at);
        // After one that took too long the others are not waited for. They are read all the same.
        const ms = isLate ? 0 : until - clock.elapsed();
        const first = await this.#inTime(ms, blob, 'words', signal);
        if (first !== null) notes.push(first);
        const words = read(first);
        const isRead =
          words !== null && (words.fault !== undefined || words.hides.length > 0 || isEnough(words));
        const note =
          words === null || isRead
            ? words
            : read(await this.#inTime(until - clock.elapsed(), blob, 'copy', signal));
        isLate = note === null;
        if (note === null)
          void desk.make(blob).then(
            (late) => {
              index.give(ref.id);
              this.#warn(at, [late]);
            },
            () => undefined,
          );
        else if (isRead) rows.mark(ref.id, { state: 'words' });
        else if (note.copy !== undefined) shown.add(blob);
        if (note !== null) index.give(ref.id);
      } catch (e) {
        log().error('pictures.admit', e, { blob });
      }
    }
    this.#warn(at, notes);
    return shown;
  }
  #warn(at: PicturePlace, notes: readonly PictureNote[]): void {
    try {
      this.#p.rows.warn(at, notes);
    } catch (e) {
      this.#p.log().error('pictures.warn', e, { run: at.runId });
    }
  }
  async #inTime(
    ms: number,
    blob: string,
    want: 'words' | 'copy',
    signal: AbortSignal,
  ): Promise<PictureNote | null> {
    const there = this.#p.rows.note(blob);
    if (ms <= 0) return want === 'words' || there?.copy !== undefined ? there : null;
    let stop = (): void => undefined;
    const stopped = new Promise<null>((resolve) => {
      stop = () => resolve(null);
      signal.addEventListener('abort', stop, { once: true });
    });
    try {
      return await Promise.race([this.#p.desk.within(ms, blob, 0, want), stopped]);
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  claim(blobs: readonly string[], at: PicturePlace, kind: 'turn' | 'reader'): Set<string> {
    const { rows } = this.#p;
    const granted = rows.claim(
      blobs.map((blob) => ({ blob })),
      at,
      kind,
    );
    for (const blob of blobs) if (!granted.has(blob)) this.described(blob, at, { state: 'day_limit' });
    return granted;
  }
  sent(runId: string, blobs: readonly string[]): void {
    try {
      this.#p.rows.sent(runId, blobs);
    } catch (e) {
      this.#p.log().error('pictures.sent', e, { run: runId });
    }
  }

  described(
    blob: string,
    at: PicturePlace,
    { state, text, by }: { state: PictureState; text?: string; by?: ModelRef },
  ): void {
    const { index, labels, log, redactor, rows } = this.#p;
    try {
      const ref = rows.find({ blob }, at);
      if (ref === null) return;
      // An answer can hold whatever the conversation knows, from mail as well as from another space (SEC-025).
      if (text !== undefined) rows.refer({ blob, labels: unionLabels(ref.labels, labels(at.threadId)) }, at);
      rows.mark(ref.id, {
        state,
        ...(text === undefined
          ? {}
          : {
              text: redactor().redact(text.slice(0, SAID_CHARS), 'store', { thread: at.threadId }).text,
              runId: at.runId,
            }),
        ...(by === undefined ? {} : { readBy: nameOf(by) }),
      });
      if (text !== undefined) index.give(ref.id);
    } catch (e) {
      log().error('pictures.described', e, { blob });
    }
  }
  isDescribed(blob: string, at: PicturePlace): boolean {
    const ref = this.#p.rows.find({ blob }, at);
    return ref?.state === 'described' && ref.runId === at.runId;
  }

  pageTexts(blob: string, at: Pick<PicturePlace, 'threadId' | 'space'>): Record<number, string> {
    const { rows } = this.#p;
    const said = rows
      .pageRefs(blob, at)
      .flatMap((r) => (r.description === null ? [] : [[r.page, r.description]]));
    const read = rows
      .pages(blob)
      .flatMap((n) => (!n.careful || n.text === '' || isBare(n) ? [] : [[n.page, n.text]]));
    return Object.fromEntries([...said, ...read]) as Record<number, string>;
  }

  async glimpse(jpeg: Uint8Array, at: Glimpse): Promise<{ text: string; by: string } | { none: string }> {
    const { labels, rows } = this.#p;
    const { labels: brings, question, runId, signal, space, stepId, threadId } = at;
    const policy = contextPolicy(unionLabels(labels(threadId), brings), space);
    const chain = await this.seeing(policy, at);
    if ('none' in chain) return { none: NO_EYES[chain.none] };
    // It says nothing of the picture, and no file has this name.
    const blob = `passing-${randomUUID()}`;
    if (!rows.claim([{ blob }], at, 'look').has(blob)) return { none: NO_ROOM };
    this.#passing.set(blob, jpeg);
    try {
      const ask = { chain, policy, question, runId, signal, stepId, threadId, pictures: [blob] };
      const { text, by } = await lookedAt({ ...this.#p, pictures: this }, ask);
      return { text: parted(text, 1)[0] ?? text, by: nameOf(by) };
    } finally {
      this.#passing.delete(blob);
    }
  }

  async open(blob: string): Promise<{ bytes: Uint8Array; mediaType: string }> {
    const passing = this.#passing.get(blob);
    if (passing !== undefined) return { bytes: passing, mediaType: 'image/jpeg' };
    const { blobs, rows } = this.#p;
    const note = rows.note(blob) ?? rows.ofCopy(blob);
    if (note?.copy === undefined || note.hides.length > 0)
      throw new XinuError('policy_blocked', 'there is no copy of this picture that a model may see');
    return { bytes: await readBlob(blobs(), note.copy.blob), mediaType: 'image/jpeg' };
  }
}
