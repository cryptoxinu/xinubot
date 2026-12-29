import type { FileCandidate, FileVersion, FilesCard, Labels } from '@xinu/proto';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { CardAnswer } from '../gateway/ports.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { StoredFile } from '../voices/drafts.ts';
import { without } from '../voices/without.ts';
import { cardOf, inWords } from './card.ts';
import type { MacWaits } from './mac-waits.ts';
import type { Candidates, FileKey, Goal, Picks, Search } from './picks.ts';
import { shownName, sourcesFor } from './sources.ts';
import type { Asker, Checked, FileSource, OnlineAt } from './types.ts';

/** A larger file is not brought here (rule 15). */
export const MOST_BYTES = 50 * 1024 * 1024;
/** For the check and the bytes of one file. */
export const FETCH_MS = 110_000;

type Why =
  | 'gone'
  | 'not_allowed'
  | 'changed'
  | 'late'
  | 'too_large'
  | 'only_there'
  | 'signed_out'
  | 'no_room'
  | 'unreachable'
  | 'draft_changed';
const WORDS: Readonly<Record<Why, string>> = {
  gone: 'That file is no longer there.',
  not_allowed: 'I may no longer look where that file lies.',
  changed: 'That file has changed since I looked. Tap it again to take it as it is now.',
  late: 'That took longer than ten minutes, so please tap the file again.',
  too_large: 'That file is too large to be brought here, so it stays where it is.',
  only_there:
    'That is no file but a sheet that exists at its service alone, so it stays there. Open it there.',
  signed_out: 'You need to sign in again to the account where that file lies.',
  no_room: 'There is too little room left on this Mac for that file.',
  unreachable: 'The place of that file did not answer. Tap it again to try once more.',
  draft_changed: 'The draft has changed since, so the file was not attached to it.',
};
/** The file that was tapped is not had, and why. `now`: what its place says of it since. */
export class NotHad extends Error {
  readonly why: Why;
  readonly now: Partial<Checked>;
  /** Of a file that no copy is made of: where the tools can read it. */
  readonly liesAt: string | OnlineAt | undefined;

  constructor(why: Why, now: Partial<Checked> = {}, liesAt?: string | OnlineAt) {
    super(WORDS[why]);
    this.why = why;
    this.now = now;
    this.liesAt = liesAt;
  }
}

/** What a draft takes of a file that the owner has chosen for it. */
export interface AttachPort {
  /** Throws unless it is still at this revision and can be changed. */
  boundTo(
    r: Pick<Tx, 'prepare'>,
    q: { draftId: string; rev: number; space: string; threadId: string },
  ): { audience: string };
  attach(t: Tx, to: Extract<Goal, { kind: 'draft' }>, file: StoredFile, labels: Labels): { rev: number };
}
export interface HandParts {
  macs?: MacWaits;
  clock: Clock;
  store: () => Store;
  picks: Picks;
  drafts: () => AttachPort | null;
  askerOf: (runId: string) => Asker;
  failed: (what: string, error: unknown) => void;
  /** Only a test gives it. */
  sources?: (a: Asker) => FileSource[];
}
export interface Handed {
  blob: string;
  name: string;
  size: number;
  labels: Labels;
  cardId: string;
  draftRev?: number;
  /** Where the file itself lies, when that is in an account with files. */
  liesAt?: OnlineAt;
}

/** Takes a file that the owner has tapped, and nothing else: no function here is given a name, a place or a goal. */
export class Hands {
  readonly #p: HandParts;
  readonly #stop = new AbortController();
  readonly #under = new Map<string, Promise<void>>();

  constructor(p: HandParts) {
    this.#p = p;
  }

  /**
   * Asks its place once more and brings the bytes here. `settle` runs the one change that makes it a file of this chat, in
   * the transaction of whoever asked.
   */
  async take<R>(s: Search, signal: AbortSignal, settle: (work: (t: Tx) => Handed) => R): Promise<R> {
    const { store, picks } = this.#p;
    const { picked: key } = s;
    if (key === null) throw new XinuError('invalid_argument', 'the owner has not chosen a file on this card');
    // Before its place is asked at all, and once more right before the bytes are.
    const mustBeMeant = (): void => store().readTx((r) => this.#mustBeMeant(r, s.id));
    mustBeMeant();
    const source = (this.#p.sources ?? sourcesFor)(this.#p.askerOf(s.runId)).find((x) => x.id === key.source);
    // Its folder, its account or its space is no longer one of this run.
    if (source === undefined || source.mac?.selection !== key.selection) throw new NotHad('not_allowed');
    const now = await reached(signal, () => source.check(key.ref, signal));
    if (typeof now === 'string') throw new NotHad(now);
    const isOther =
      now.size !== key.size ||
      (key.version !== undefined && now.version !== key.version) ||
      (key.digest !== undefined && now.digest !== undefined && now.digest !== key.digest);
    if (isOther) throw new NotHad('changed', now);
    const [path, online] = [source.pathOf?.(key.ref), source.onlineOf?.(key.ref)];
    if (now.size > MOST_BYTES) throw new NotHad('too_large', {}, path);
    mustBeMeant();
    const fetching = { maxBytes: MOST_BYTES, signal, expected: now };
    const {
      blob,
      labels,
      name = key.name,
    } = await reached(signal, () => source.fetch(key.ref, fetching), online).catch(async (e: unknown) => {
      if (!(e instanceof NotHad) || e.why !== 'changed') throw e;
      // The owner is asked again, and the next tap is bound to the file as it is by then.
      const next = await reached(signal, () => source.check(key.ref, signal));
      throw typeof next === 'string' ? new NotHad(next) : new NotHad('changed', next);
    });
    // A digest of the place's own kind says nothing of ours.
    if (key.digest !== undefined && /^[0-9a-f]{64}$/.test(key.digest) && key.digest !== blob)
      throw new NotHad('changed', now);
    signal.throwIfAborted();
    return settle((t) => {
      const there = picks.byId(t, s.id);
      if (there === null) throw new NotHad('gone');
      this.#mustHold(t, there);
      const size = Number(
        t.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([blob])?.['size'] ?? now.size,
      );
      const file = { name, sha256: blob, size };
      let draftRev: number | undefined;
      if (there.goal.kind === 'draft') draftRev = this.#attach(t, there.goal, file, labels);
      const cardId = t.putCard({
        ...{ threadId: s.threadId, runId: s.runId, createdBy: 'engine', labels, kind: 'file' },
        body: { blob, name },
      });
      picks.used(t, there, { blob, name });
      return {
        ...{ blob, name, size, labels, cardId },
        ...(draftRev === undefined ? {} : { draftRev }),
        ...(online === undefined ? {} : { liesAt: online }),
      };
    });
  }

  /** The tap is still one: made by a device that is in use and the owner's, not long ago, and used by nobody. */
  #mustHold(r: Pick<Tx, 'prepare'>, s: Search): void {
    if (s.usedAt !== null) throw new XinuError('conflict', 'this file has been handed over already');
    if (s.until === null || s.until < this.#p.clock.now()) throw new NotHad('late');
    const by = r
      .prepare("SELECT 1 FROM devices WHERE id = ? AND state = 'enrolled' AND is_owners IS NOT 0")
      .get([s.deviceId]);
    if (by === undefined) throw new NotHad('not_allowed');
  }
  /** The tap holds, and what the file is for is still what it was then: a draft at its revision, to the same people. */
  #mustBeMeant(r: Pick<Tx, 'prepare'>, id: string): void {
    const s = this.#p.picks.byId(r, id);
    if (s === null) throw new NotHad('gone');
    this.#mustHold(r, s);
    if (s.goal.kind !== 'draft') return;
    const { draftId, rev, audience } = s.goal;
    const { space, threadId } = s;
    const is = this.#asked((drafts) => drafts.boundTo(r, { draftId, rev, space, threadId }).audience);
    if (is !== audience) throw new NotHad('draft_changed');
  }
  #attach(t: Tx, to: Extract<Goal, { kind: 'draft' }>, file: StoredFile, labels: Labels): number {
    return this.#asked((drafts) => drafts.attach(t, to, file, labels).rev);
  }
  #asked<T>(ask: (drafts: AttachPort) => T): T {
    const drafts = this.#p.drafts();
    if (drafts === null) throw new NotHad('draft_changed');
    try {
      return ask(drafts);
    } catch (e) {
      if (e instanceof XinuError && ['conflict', 'not_found'].includes(e.code))
        throw new NotHad('draft_changed');
      throw e;
    }
  }

  /** Everything that the owner does on the card. What it says is an id of this very card, and never a file or a place. */
  answers(): CardAnswer {
    const { picks } = this.#p;
    const wrong = (): never => {
      throw new XinuError('invalid_argument', 'the answer does not fit the card');
    };
    return (t, card, answer, c) => {
      if (card.kind !== 'files') return wrong();
      const s = picks.ofCard(t, card.id);
      if (s === null)
        throw new XinuError('conflict', 'what was found then is no longer known. Ask for it again');
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return wrong();
      const { action, candidate, ...rest } = answer;
      if (Object.keys(rest).length > 0 || (action !== 'pick') !== (candidate === undefined)) return wrong();
      if (s.picked !== null) throw new XinuError('conflict', 'a file was chosen on this card already');
      const zone = ownerZone(t);
      const show = (body: FilesCard): 'stays' => {
        t.updateCard(card.id, { body, fallback: inWords(body, zone) });
        return 'stays';
      };
      const body = without(card.body, 'problem');
      if ((action === 'look_when_on' || action === 'no_mac') && this.#p.macs)
        return show(this.#p.macs.tap(t, s, body, action));
      if (action === 'more') {
        const all = s.candidates.shown;
        return show({ ...body, candidates: all, more: 0 });
      }
      if (action === 'none') {
        const shown = body.candidates.map((f) => f.id);
        picks.none(t, s, shown, c.deviceId);
        return 'final';
      }
      if (action !== 'pick' || typeof candidate !== 'string') return wrong();
      const key = s.candidates.keys.find((k) => k.id === candidate);
      if (key === undefined) throw new XinuError('conflict', 'the card shows other files by now');
      const chosen = { ...body, chosen: key.id };
      picks.picked(t, s.id, key, c.deviceId);
      // A run that waits takes it itself, and only by the id of this tap.
      if (s.goal.kind !== 'chat') return { final: chosen };
      this.#p.clock.setTimer(0, () => this.bring(s.id));
      return show(chosen);
    };
  }

  /** Brings a file into its chat, with no run and no model. The card stays open until it is there, or says why not. */
  bring(id: string): void {
    if (this.#stop.signal.aborted || this.#under.has(id)) return;
    const job = this.#bring(id)
      .catch((e: unknown) => {
        if (!this.#stop.signal.aborted) this.#p.failed('bring', e);
      })
      .finally(() => this.#under.delete(id));
    this.#under.set(id, job);
  }
  async #bring(id: string): Promise<void> {
    const { clock, store, picks } = this.#p;
    const s = store().readTx((r) => picks.byId(r, id));
    if (s === null || s.picked === null || s.usedAt !== null || s.goal.kind !== 'chat') return;
    const late = new AbortController();
    const timer = clock.setTimer(FETCH_MS, () => late.abort());
    try {
      await this.take(s, AbortSignal.any([this.#stop.signal, late.signal]), (work) =>
        store().tx((t) => {
          work(t);
          if (s.cardId !== null) t.updateCard(s.cardId, { state: 'resolved', resolvedBy: s.deviceId });
        }),
      );
    } catch (e) {
      // The next start brings it, or says that it was too late.
      if (this.#stop.signal.aborted) return;
      const why = late.signal.aborted ? new NotHad('unreachable') : e;
      if (!(why instanceof NotHad)) this.#p.failed('take', e);
      this.askAgain(s, why instanceof NotHad ? why : new NotHad('unreachable'));
    } finally {
      timer.cancel();
    }
  }
  /** Draws the card again, with what is known of the file now. */
  askAgain(s: Search, why: NotHad): void {
    const { store, picks } = this.#p;
    store().tx((t) => {
      const there = picks.byId(t, s.id);
      if (there === null || there.cardId === null || there.usedAt !== null) return;
      const row = t.prepare('SELECT state, body FROM cards WHERE id = ?').get([there.cardId]);
      if (row?.['state'] !== 'open') return;
      const before = JSON.parse(String(row['body'])) as FilesCard;
      const news = withNews(there, why);
      const next = picks.reopen(t, there, this.#p.macs?.retry(t, there, news, why.why) ?? news);
      const rest = without(before, 'chosen');
      const seen = new Set(before.candidates.map((f) => f.id));
      // What the owner has not asked for with "more" yet stays behind it.
      const behind = new Set(there.candidates.shown.map((f) => f.id).filter((id) => !seen.has(id)));
      const candidates = next.candidates.shown.filter((f) => !behind.has(f.id));
      const body: FilesCard = {
        ...{ ...rest, candidates, more: next.candidates.shown.length - candidates.length },
        looked: waitingPlaces(before, next.candidates),
        problem:
          why.why === 'unreachable' && next.candidates.later?.devices.some((d) => d.waiting)
            ? 'Your Mac went offline. I will look again when it comes back.'
            : why.message,
      };
      t.updateCard(there.cardId, { body, fallback: inWords(body, ownerZone(t)) });
    });
  }
  /** The same for a run that waits: its card is settled, so there is a new one. Null: nothing is left to choose from. */
  anew(t: Tx, s: Search, why: NotHad): { search: Search; body: FilesCard; fallback: string } | null {
    const news = withNews(s, why);
    const candidates = this.#p.macs?.retry(t, s, news, why.why) ?? news;
    if (candidates.shown.length === 0 && !candidates.later?.devices.some((d) => d.waiting)) return null;
    const before = JSON.parse(
      String(t.prepare('SELECT body FROM cards WHERE id = ?').get([s.cardId])?.['body'] ?? '{"looked":[]}'),
    ) as FilesCard;
    const search = this.#p.picks.add(t, { ...s, candidates });
    const body = cardOf(search, {
      looked: waitingPlaces(before, candidates),
      problem:
        why.why === 'unreachable' && candidates.later?.devices.some((d) => d.waiting)
          ? 'Your Mac went offline. I will look again when it comes back.'
          : why.message,
      draft: before.draft,
    });
    return { search, body, fallback: inWords(body, ownerZone(t)) };
  }

  /** Files that were on their way when the daemon ended. */
  resume(): void {
    const { store, picks } = this.#p;
    for (const s of store().readTx((r) => picks.unfinished(r))) this.bring(s.id);
  }
  async stop(): Promise<void> {
    this.#stop.abort();
    await Promise.all(this.#under.values());
  }
}

/**
 * One that is gone or closed to us goes from the list. One that changed is shown and known as it is now, under another id,
 * so that a tap means what the card said when it was made.
 */
function withNews(s: Search, { why, now }: NotHad): Candidates {
  const { picked, candidates: c } = s;
  if (picked === null) return c;
  if (why === 'gone' || why === 'not_allowed') {
    return {
      keys: c.keys.filter((k) => k.id !== picked.id),
      shown: c.shown.flatMap((f) => withoutVersion(f, picked.id)),
    };
  }
  if (why !== 'changed') return c;
  const { version, digest, size = picked.size } = now;
  const { id: wasId, source, ref } = picked;
  const id = nextId(wasId);
  const name = now.name === undefined ? picked.name : shownName(now.name);
  const known: FileKey = {
    ...{ id, source, ref, name, size },
    ...(picked.selection === undefined ? {} : { selection: picked.selection }),
    ...(version === undefined ? {} : { version }),
    ...(digest === undefined ? {} : { digest }),
  };
  const asItIs = <F extends FileVersion>(f: F): F =>
    f.id !== wasId
      ? f
      : {
          ...{ ...f, id, name, size: Math.max(0, Math.round(size)) },
          ...(now.changedAt === undefined ? {} : { changedAt: Math.max(0, Math.round(now.changedAt)) }),
        };
  const shown = c.shown.map((f): FileCandidate => {
    const isAway = f.id === wasId ? now.notDownloaded : f.notDownloaded;
    return {
      ...{ ...without(asItIs(f), 'notDownloaded'), versions: f.versions.map(asItIs) },
      ...(isAway === true ? { notDownloaded: true } : {}),
    };
  });
  return { shown, keys: c.keys.map((k) => (k.id === wasId ? known : k)) };
}
/** "1-2", then "1-2r2" and "1-2r3". */
const nextId = (id: string): string =>
  id.replace(/(?:r(\d+))?$/, (_, n: string | undefined) => `r${Number(n ?? 1) + 1}`);
/** The other versions of a paper stay when one of them is gone, and the first of them stands for it then. */
function withoutVersion(f: FileCandidate, id: string): FileCandidate[] {
  const versions = f.versions.filter((v) => v.id !== id);
  if (f.id !== id) return [{ ...f, versions }];
  const [next, ...rest] = versions;
  return next === undefined ? [] : [{ ...f, ...next, versions: rest }];
}
/** A pick can lose contact after a successful search. Keep the stop action available during the retry. */
function waitingPlaces(before: FilesCard, candidates: Candidates): FilesCard['looked'] {
  return before.looked.map((place) => {
    const retry = candidates.later?.devices.find((d) => d.id === place.mac && d.waiting);
    return retry
      ? { ...place, waiting: true, found: 0, state: retry.changed ? place.state : 'offline' }
      : place;
  });
}
/** A place that does not answer now is no reason to say that the file is gone. */
async function reached<T>(signal: AbortSignal, work: () => Promise<T>, online?: OnlineAt): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (signal.aborted) throw e;
    if (e instanceof XinuError) {
      if (e.code === 'not_found') throw new NotHad('gone');
      if (e.code === 'needs_sign_in') throw new NotHad('signed_out');
      if (e.code === 'policy_blocked' || e.code === 'paused') throw new NotHad('not_allowed');
      if (e.code === 'disk_low') throw new NotHad('no_room');
      if (e.code === 'invalid_argument' && /large/.test(e.message)) throw new NotHad('too_large');
      if (e.code === 'unsupported')
        throw /large/.test(e.message) ? new NotHad('too_large') : new NotHad('only_there', {}, online);
      if (e.code === 'conflict' && /changed/.test(e.message)) throw new NotHad('changed');
    }
    throw new NotHad('unreachable');
  }
}
