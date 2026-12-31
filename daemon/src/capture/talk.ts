import type { CardRecord } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { putQuestion } from '../gateway/asked.ts';
import { isInTheirHand } from '../gateway/owner-act.ts';
import type { NoticeAct, QuestionKind } from '../gateway/ports.ts';
import { staysInside } from '../memory/rounds.ts';
import type { Clock } from '../ports.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { askedOf, atRest, bringBack, putAway } from '../trackers/at-rest.ts';
import type { Trackers } from '../trackers/module.ts';
import { findCollection, findRow, liveRows } from '../trackers/rows.ts';
import { saidOn, wordsOf } from '../trackers/said.ts';
import type { Collection, Values } from '../trackers/types.ts';
import { same } from '../trackers/values.ts';
import { aboutOf, behind, forget, postponed, remember, trackerBehind } from './behind.ts';
import { type Last, correction, lastEntry } from './correct.ts';
import { CLOSE } from './end.ts';
import {
  entryLine,
  filled,
  isLog,
  labelsOf,
  nameOf,
  ownersWord,
  partedBy,
  readingFor,
  tellEntry,
  valueWords,
} from './entry.ts';
import { type Fit, fitting, fittingIn } from './fitting.ts';
import { hasOtherHome } from './one-home.ts';
import type { Photo } from './photo.ts';
import { type Wish, meantBy, wishOf } from './words.ts';

/** A tracker was put away, or is kept again, by the owner's own words. */
export const TRACKER_STOPPED = 'tracker_stopped';
export const TRACKER_AGAIN = 'tracker_again';
/** The question where an entry goes that fits more than one of them. */
export const WHERE_TO = 'capture_where';
/** The owner has chosen, and it could not be written. */
const NOT_WRITTEN = 'I could not write that down. Say it once more, please.';
const NOT_DONE = 'I could not do that with your log. Say it once more, please.';
const IS_THERE = 'What stands there already is as new as that, so I wrote nothing down.';
const CHANGED = 'I wrote nothing down, as that log has changed since. Say it once more, please.';
/** Of more trackers than this no question is short. */
const MOST_ASKED = 4;

export interface CaptureParts {
  clock: Clock;
  trackers: () => Trackers;
}
type Write = (t: Tx) => void;
type Said = Pick<FirstMessage, 'id' | 'words' | 'threadId' | 'space'> & { runId?: string };

/**
 * What the owner tells of becomes a row with no request to a model, when the whole message is an entry of one tracker (rule
 * 55). Whatever is not sure is passed on.
 */
export class CaptureTalk {
  readonly #p: CaptureParts;
  constructor(p: CaptureParts) {
    this.#p = p;
  }

  answer = (m: FirstMessage, ctx: HandlerContext): HandlerAnswer => {
    const write = ctx.read((r) => this.#write(r, m));
    if (write === null) return 'pass';
    return {
      handled: (t) => {
        write(t);
        return undefined;
      },
    };
  };

  #write(r: Reader, m: FirstMessage): Write | null {
    // Only their own hand and their own words: what was pasted, quoted or forwarded was said by somebody else.
    if (!isInTheirHand(r, m.id) || saidOn(r, m.id, m.space) === null || staysInside(r, m.threadId))
      return null;
    const now = this.#p.clock.now();
    const last = lastEntry(r, m.threadId, now);
    const wish = wishOf(m.words);
    if (wish !== null) return this.#carryOut(r, m, wish, last);
    if (last !== null) {
      const values = correction(m.words, last, readingFor(r, last.c, now));
      if (values !== null) return (t) => this.#correct(t, m, last, values);
    }
    if (hasOtherHome(m.words) || answersReminder(r, m.threadId)) return null;
    const fits = fitting(r, { ...m, at: now, templates: this.#p.trackers().templates() });
    const [one, ...more] = fits ?? [];
    if (one === undefined) return null;
    if (more.length === 0) return (t) => this.enter(t, m, one, now);
    return more.length < MOST_ASKED ? (t) => this.#ask(t, m, [one, ...more]) : null;
  }

  // -- An entry

  /** `at`: when it was said, which is the day of an entry that names none. `photo`: the picture that it was read in. */
  enter(t: Tx, m: Said, { c: seen, values }: Fit, at: number, photo?: Photo): void {
    const [trackers, today] = [this.#p.trackers(), dayOf(at, ownerZone(t)).name];
    const changeId = trackers.newChange();
    const isNew = findCollection(t, m.space, seen.slug) === null;
    const isKept = trackers.templates().some((x) => x.slug === seen.slug && x.keptBy !== undefined);
    // Whoever keeps the rows of money adds this day by itself, and only a day that was named is given.
    const said =
      isKept && photo === undefined
        ? withoutDay(seen, values, dayOf(this.#p.clock.now(), ownerZone(t)).name)
        : values;
    const all = isLog(seen.schema)
      ? filled(seen, values, { today, kind: photo === undefined ? 'said' : 'photo', of: m.id })
      : partedBy(seen, said);
    const now = this.#p.clock.now();
    const theirs = ownersWord(t, m.id, now);
    const { record, older } = trackers.writeRecord(t, {
      ...{ ...all, space: m.space, collection: seen.slug, changeId, said: m.id, origin: 'owner' },
      ...(photo === undefined
        ? { labels: labelsOf(seen), evidence: [theirs] }
        : {
            ...{ photo: true, labels: { ...labelsOf(seen), untrusted: true } },
            evidence: [
              { kind: 'picture', ref: photo.blob, digest: sha256Hex(photo.text), observedAt: now },
              theirs,
            ],
          }),
    });
    if (older === true || record.change === 'unchanged')
      throw new XinuError('conflict', 'nothing was written of it', { reason: 'unchanged' });
    this.#tell(t, m, {
      slug: seen.slug,
      recordId: record.id,
      changeId,
      isFirst: isNew,
      isRead: photo !== undefined,
    });
  }

  #tell(
    t: Tx,
    m: Said,
    w: {
      slug: string;
      recordId: string;
      changeId: string;
      isFirst?: boolean;
      isRead?: boolean;
      was?: string;
    },
  ): void {
    const trackers = this.#p.trackers();
    const [c, row] = [findCollection(t, m.space, w.slug), findRow(t, w.recordId)];
    if (c === null || row === null) throw new XinuError('not_found', 'there is no such row');
    const text = entryLine(c, row.data, {
      today: dayOf(this.#p.clock.now(), ownerZone(t)).name,
      ...(w.isFirst === undefined ? {} : { isFirst: w.isFirst }),
      ...(w.was === undefined ? {} : { was: w.was }),
    });
    tellEntry(t, c, { text, changeId: w.changeId, isRead: w.isRead === true, ...m }, (...x) =>
      trackers.rename(...x),
    );
  }

  /** One line of code in the talk, with no name or figure in it. */
  tells(t: Tx, m: Pick<Said, 'threadId' | 'runId'>, text: string): void {
    t.putMessage({
      ...{ role: 'bot', source: 'bot', origin: 'system', threadId: m.threadId },
      ...(m.runId === undefined ? {} : { runId: m.runId }),
      blocks: [{ type: 'text', text }],
    });
  }

  // -- "No, 6"

  #correct(t: Tx, m: Said, { c, row }: Last, values: Values): void {
    const trackers = this.#p.trackers();
    const changeId = trackers.newChange();
    const [field = ''] = Object.keys(values);
    // The line shows the whole row again and what stood there before: one word of another hand in either is enough.
    const isRead = row.labels.untrusted;
    const { record } = trackers.writeRecord(t, {
      ...{ space: c.space, collection: c.slug, key: {}, recordId: row.id, rev: row.rev, values, changeId },
      ...{ said: m.id, origin: 'owner', labels: labelsOf(c) },
      evidence: [ownersWord(t, m.id, this.#p.clock.now())],
    });
    if (record.change === 'unchanged')
      throw new XinuError('conflict', 'nothing was written of it', { reason: 'unchanged' });
    this.#tell(t, m, {
      slug: c.slug,
      recordId: row.id,
      changeId,
      isRead,
      was: valueWords(c, field, row.data),
    });
  }

  // -- Which of them

  /** The one short question, when two trackers fit: it is asked by code, and its answer writes the row. */
  #ask(t: Tx, m: Said, fits: readonly Fit[]): void {
    const labels = { ...NONE, spaces: [m.space], private: fits.some((f) => f.c.schema.private) };
    // The question outlives its run, so the run itself has one line of its own.
    this.tells(t, m, 'That fits more than one of your logs.');
    const day = dayOf(this.#p.clock.now(), ownerZone(t)).name;
    const cardId = putQuestion(t, {
      // The same words of the same day are the same question.
      ...{ kind: WHERE_TO, asks: JSON.stringify([m.threadId, day, m.words.trim().toLowerCase()]) },
      ...{ threadId: m.threadId, labels },
      ...{ prompt: 'Where does it go?', options: fits.map((f) => nameOf(f.c.slug)) },
    });
    remember(t, { cardId, about: `message:${m.id}`, now: this.#p.clock.now() });
  }

  /** Over when the message is gone, no log takes it any more, or the owner has written the same down since. */
  readonly where: QuestionKind = {
    ...{ tells: true, inTalk: true },
    over: (r, { cardId, askedAt }) => {
      const [, messageId = ''] = /^message:(.+)$/.exec(behind(r, cardId) ?? '') ?? [];
      const said = r
        .prepare(
          `SELECT m.created_at, m.thread_id, t.space, c.body FROM messages m JOIN threads t ON t.id = m.thread_id, cards c
           WHERE m.id = ? AND c.id = ?`,
        )
        .get([messageId, cardId]);
      const space = String(said?.['space']);
      if (said === undefined || saidOn(r, messageId, space) === null) return NOT_WRITTEN;
      const at = Number(said['created_at']);
      const { options = [] } = JSON.parse(String(said['body'])) as { options?: string[] };
      const w = {
        ...{ id: messageId, words: wordsOf(r, messageId), threadId: String(said['thread_id']), space, at },
        templates: this.#p.trackers().templates(),
      };
      const fits = options.flatMap((o) => fittingIn(r, w, (c) => nameOf(c.slug) === o) ?? []);
      // A tap can bring a log back, but there is nothing left to ask once every option is at rest.
      const resting = atRest(r, space);
      if (fits.every(({ c }) => resting.has(c.slug))) return CHANGED;
      const today = dayOf(at, ownerZone(r)).name;
      const isThere = fits.some(({ c, values }) => {
        const all = isLog(c.schema)
          ? filled(c, values, { today, kind: 'said', of: messageId }).values
          : values;
        return liveRows(r, c).some(
          (x) => x.updatedAt > askedAt && Object.entries(all).every(([f, v]) => same(x.data[f], v)),
        );
      });
      return isThere ? IS_THERE : null;
    },
  };

  /** The owner has chosen. The sentence is read once more, as the trackers may be others by now. */
  answered(t: Tx, cardId: string): void {
    const [about, card] = [behind(t, cardId), choiceOn(t, cardId)];
    if (about === null) return;
    const c = trackerBehind(t, cardId);
    forget(t, cardId);
    if (card === null) return;
    const [, messageId = ''] = /^message:(.+)$/.exec(about) ?? [];
    if (messageId !== '') this.#chosen(t, messageId, card);
    else if (c !== null && askedOf(t, c).card === cardId) this.#kept(t, c, card);
  }
  /** Whether they still keep a tracker that was silent for long, or that has come to its end. */
  #kept(t: Tx, c: Collection, { answer, threadId }: Choice): void {
    const now = this.#p.clock.now();
    if (answer !== CLOSE) return bringBack(t, c, now);
    putAway(t, c, now);
    this.#say(t, c, { code: TRACKER_STOPPED, text: stoppedLine(c), threadId });
  }
  /** Their choice is a row or a line that says why not, whatever became of the message and the tracker meanwhile. */
  #chosen(t: Tx, messageId: string, { answer, threadId }: Choice): void {
    const said = t
      .prepare(
        `SELECT m.created_at, t.space FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id = ?`,
      )
      .get([messageId]);
    if (said === undefined) return this.tells(t, { threadId }, NOT_WRITTEN);
    const [space, at] = [String(said['space']), Number(said['created_at'])];
    if (saidOn(t, messageId, space) === null) return this.tells(t, { threadId }, NOT_WRITTEN);
    const m: Said = { id: messageId, words: wordsOf(t, messageId), threadId, space };
    const templates = this.#p.trackers().templates();
    const one = fittingIn(t, { ...m, at, templates }, (c) => nameOf(c.slug) === answer);
    if (one === null) return this.tells(t, m, CHANGED);
    try {
      t.savepoint(() => this.enter(t, m, one, at));
    } catch (e) {
      if (!(e instanceof XinuError) || e.retryable) throw e;
      if (e.details?.['reason'] !== 'unchanged') return this.tells(t, m, NOT_WRITTEN);
      // They have named it, so it is kept again although it says the same already.
      bringBack(t, one.c, this.#p.clock.now());
      this.tells(t, m, IS_THERE);
    }
  }
  /** Something else than their answer stood in the way. It is tried again, and after the last time they are told. */
  failed(t: Tx, cardId: string): void {
    const about = behind(t, cardId);
    if (about === null || postponed(t, cardId, this.#p.clock.now())) return;
    forget(t, cardId);
    const card = t.prepare('SELECT thread_id FROM cards WHERE id = ?').get([cardId]);
    if (card === undefined) return;
    const threadId = String(card['thread_id']);
    this.tells(t, { threadId }, about.startsWith('message:') ? NOT_WRITTEN : NOT_DONE);
  }

  // -- "Stop tracking runs"

  #carryOut(r: Reader, m: FirstMessage, wish: Wish, last: Last | null): Write | null {
    const c = meantBy(r, m.space, wish, last?.c ?? trackerAbove(r, m.threadId));
    if (c === null) return null;
    return (t) => {
      const isStop = wish.do === 'stop';
      if (isStop) putAway(t, c, this.#p.clock.now());
      else bringBack(t, c, this.#p.clock.now());
      const text = isStop ? stoppedLine(c) : `${nameOf(c.slug)}: I write it down again.`;
      this.#say(t, c, { code: isStop ? TRACKER_STOPPED : TRACKER_AGAIN, text, ...m });
    };
  }
  #say(t: Tx, c: Collection, w: { code: string; text: string; threadId: string; runId?: string }): void {
    const cardId = putNotice(t, {
      ...{ code: w.code, text: w.text, actions: ['undo', 'ack'], labels: labelsOf(c) },
      ...{ threadId: w.threadId, ...(w.runId === undefined ? {} : { runId: w.runId }) },
    });
    if (cardId !== null) remember(t, { cardId, about: aboutOf(c), now: this.#p.clock.now() });
  }
  onUndo: NoticeAct = (t, card: CardRecord, action) => {
    const at = card.kind === 'notice' ? trackerBehind(t, card.id) : null;
    if (action !== 'undo' || at === null || card.kind !== 'notice')
      throw new XinuError('unsupported', 'this notice has no such button');
    const now = this.#p.clock.now();
    if (card.body.code === TRACKER_STOPPED) bringBack(t, at, now);
    else putAway(t, at, now);
    return 'final';
  };
}

const withoutDay = ({ schema }: Collection, values: Values, day: string): Values =>
  Object.fromEntries(
    Object.entries(values).filter(
      ([f, v]) => v !== day || schema.fields.find((x) => x.name === f)?.type !== 'date',
    ),
  );
/** The answer that the owner gave to a question of ours, from a device of their own. */
interface Choice {
  answer: string;
  threadId: string;
}
function choiceOn(r: Reader, cardId: string): Choice | null {
  const card = r
    .prepare(
      `SELECT c.state, c.thread_id, c.body, d.is_owners FROM cards c LEFT JOIN devices d ON d.id = c.resolved_by
       WHERE c.id = ?`,
    )
    .get([cardId]);
  if (card?.['state'] !== 'resolved' || card['is_owners'] !== 1) return null;
  const { answer = '' } = JSON.parse(String(card['body'])) as { answer?: string };
  return { answer, threadId: String(card['thread_id']) };
}
const stoppedLine = ({ slug }: Collection): string => `Stopped: ${nameOf(slug)}. What is there stays.`;
/** The tracker of the newest card of a talk, when that says that one was stopped or goes on. */
function trackerAbove(r: Reader, threadId: string): Collection | null {
  const card = r
    .prepare('SELECT id FROM cards WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1')
    .get([threadId]);
  return card === undefined ? null : trackerBehind(r, String(card['id']));
}

/** Whether a reminder stands right above, so that these words may be its answer. */
function answersReminder(r: Reader, threadId: string): boolean {
  const card = r
    .prepare('SELECT kind, state FROM cards WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1')
    .get([threadId]);
  return card?.['kind'] === 'reminder' && card['state'] === 'open';
}
