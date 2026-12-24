import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { ContextPolicy, ModelRef } from '../models/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { BlobStore } from '../store/index.ts';
import { readBlob } from '../tools/stored.ts';
import type { PictureDesk } from './desk.ts';
import type { PictureIndex } from './index.ts';
import { faultOf, isBare, isEnough, noteText, secretsOf } from './note.ts';
import type { PictureRows } from './rows.ts';
import { type SeeingParts, seeingModels } from './seeing.ts';
import type { ModelCopy, PictureNote, PicturePlace, PictureState, Pictures, PlacedPicture } from './types.ts';

/** How long an answer waits for all of its pictures. While the Mac does not even begin it waits less. */
const ALL_MS = 90_000;
/** Of an answer, what is kept as said about the picture that it answers to. */
const SAID_CHARS = 2_000;

export interface ServiceParts extends SeeingParts {
  clock: Clock;
  log: () => Logger;
  redactor: () => Redactor;
  blobs: () => BlobStore;
  rows: PictureRows;
  desk: PictureDesk;
  index: PictureIndex;
}
export const nameOf = (r: Pick<ModelRef, 'provider' | 'model'>): string => `${r.provider}/${r.model}`;

/** What the conversation and the tools ask of pictures (L48b). */
export class PictureService implements Pictures {
  readonly #p: ServiceParts;

  constructor(p: ServiceParts) {
    this.#p = p;
  }

  async modelCopy(blob: string, page = 0): Promise<ModelCopy> {
    const note = await this.#p.desk.within(ALL_MS, blob, page);
    if (note === null) throw new XinuError('timeout', 'this Mac is busy, so the picture is not read yet');
    if (note.fault !== undefined)
      throw new XinuError(note.fault, `the picture cannot be read: ${faultOf(note)}`);
    if (note.hides.length > 0 || note.copy === undefined)
      throw new XinuError('policy_blocked', `the picture shows ${secretsOf(note)}, so no model may see it`);
    return note.copy;
  }

  async note(blob: string, page = 0): Promise<PictureNote | { pending: true }> {
    return (await this.#p.desk.within(ALL_MS, blob, page, 'words')) ?? { pending: true };
  }

  seeing(
    policy: ContextPolicy,
    at: { bot: string; threadId: string; space: string },
  ): Promise<ModelRef[] | { none: 'no_model' | 'not_allowed' }> {
    return seeingModels(this.#p, policy, at);
  }

  attachmentNote(blob: string, threadId?: string): string {
    const { rows } = this.#p;
    return noteText(blob, rows.note(blob), threadId === undefined ? null : rows.findIn(blob, threadId));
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
    for (const { blob, labels } of pictures) {
      if (signal.aborted) break;
      try {
        const ref = rows.refer({ blob, labels }, at);
        // After one that took too long the others are not waited for. They are read all the same.
        const ms = isLate ? 0 : until - clock.elapsed();
        const words = await this.#inTime(ms, blob, 'words', signal);
        const isRead =
          words !== null && (words.fault !== undefined || words.hides.length > 0 || isEnough(words));
        const note =
          words === null || isRead
            ? words
            : await this.#inTime(until - clock.elapsed(), blob, 'copy', signal);
        isLate = note === null;
        if (note === null)
          void desk.make(blob).then(
            () => index.give(ref.id),
            () => undefined,
          );
        else if (isRead) rows.mark(ref.id, { state: 'words' });
        else if (note.copy !== undefined) shown.add(blob);
        if (note !== null) index.give(ref.id);
      } catch (e) {
        log().error('pictures.admit', e, { blob });
      }
    }
    return shown;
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

  described(
    blob: string,
    at: PicturePlace,
    { state, text, by }: { state: PictureState; text?: string; by?: ModelRef },
  ): void {
    const { index, log, redactor, rows } = this.#p;
    try {
      const ref = rows.find({ blob }, at);
      if (ref === null) return;
      rows.mark(ref.id, {
        state,
        ...(text === undefined
          ? {}
          : { text: redactor().redact(text.slice(0, SAID_CHARS), 'store').text, runId: at.runId }),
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
    const read = rows.pages(blob).flatMap((n) => (n.text === '' || isBare(n) ? [] : [[n.page, n.text]]));
    return Object.fromEntries([...said, ...read]) as Record<number, string>;
  }

  async open(blob: string): Promise<{ bytes: Uint8Array; mediaType: string }> {
    const { blobs, rows } = this.#p;
    const note = rows.note(blob) ?? rows.ofCopy(blob);
    if (note?.copy === undefined || note.hides.length > 0)
      throw new XinuError('policy_blocked', 'there is no copy of this picture that a model may see');
    return { bytes: await readBlob(blobs(), note.copy.blob), mediaType: 'image/jpeg' };
  }
}
