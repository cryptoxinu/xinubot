import type { JsonObject, Labels } from '@xinu/proto';
import type { ComputerId, OwnerAct, TakeRecorder } from '../../computers/index.ts';
import { noticeThread } from '../../engine/health.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { putQuestion, takeBack } from '../../gateway/asked.ts';
import type { QuestionKind } from '../../gateway/ports.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { Keep, Reply, Seen } from '../teach/keep.ts';
import { inputWords, listed } from '../teach/receipt.ts';
import { saved } from '../teach/teacher.ts';
import { type Shown, shownIn } from './shown.ts';

/** The kind of the question whether what was shown is kept. */
export const SHOWN = 'shown';
/** So long after the take what was recorded is there at most (rule 100). */
export const KEPT_MS = 30 * 60_000;
/** Whoever does more than this has shown the way long before. */
const MOST_ACTS = 500;
/** An example that is longer says no more of what a field takes. */
const MOST_TEXT = 200;
const SAVE = 'Save it';
const DROP = 'Don’t save';
const GONE =
  'What you showed me is not there any more, so nothing was saved. Show it to me once more, please.';
const OTHER =
  'Something about it is not as it was when I asked you, so I have saved nothing yet. Here is the question as it is now.';
const NOTHING =
  'I saw nothing in what you showed me that I could do again: you filled in no field that has a name. Tell me in a few words what I should do there.';

export interface ShowParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  keep: Pick<Keep, 'seen' | 'learnShown'>;
  /** The run that works in this computer now. Null: nobody does, or the computer is gone. */
  runIn: (computer: ComputerId) => string | null;
}
interface Take {
  id: string;
  space: string;
  runId: string | null;
  acts: OwnerAct[];
}
interface Kept {
  shown: Shown;
  /** By the time of day. A timer can come late, as after a sleep of the Mac, and then this alone counts. */
  until: number;
  timer: { cancel(): void };
  /** The card that asks about it, and what stands on it: a yes is good for that and nothing else. */
  asked?: { cardId: string; seen: Seen; n: number };
}
/** The talk in which the owner is asked, and whose bot learns it. */
interface Talk {
  threadId: string;
  bot: string;
  space: string;
}

/**
 * The one recorder of "Show me" (R-385, rules 97 to 103). It takes the acts that the judge of a computer hands it and asks
 * for nothing else. They live in this process alone, for half an hour at most: no act and no example is in a row, a file, a
 * log or a request to a model. Nothing is kept as a task before the owner has said yes to it on a card.
 */
export class ShowMe implements TakeRecorder {
  readonly #p: ShowParts;
  #now: Take | null = null;
  readonly #kept = new Map<string, Kept>();

  constructor(p: ShowParts) {
    this.#p = p;
  }
  stop(): void {
    this.#now = null;
    for (const { timer } of this.#kept.values()) timer.cancel();
    this.#kept.clear();
  }

  // -- What the judge says, in the middle of its own work

  begin({ takeId, computer, space }: Parameters<TakeRecorder['begin']>[0]): void {
    this.#now = { id: takeId, space, runId: this.#p.runIn(computer), acts: [] };
  }
  act(a: OwnerAct): void {
    const now = this.#now;
    if (now?.id !== a.takeId || now.acts.length >= MOST_ACTS) return;
    now.acts.push(a.text === undefined ? a : { ...a, text: a.text.slice(0, MOST_TEXT) });
  }
  /** A take that was lost was not brought to its end by the owner, so nothing is made of it. */
  end(takeId: string, why: 'stop' | 'hand_back' | 'lost'): void {
    const take = this.#now;
    this.#now = null;
    if (take?.id !== takeId || why === 'lost') return;
    const shown = shownIn(take.acts);
    if (shown !== null) {
      const until = this.#p.clock.now() + KEPT_MS;
      const timer = this.#p.clock.setTimer(KEPT_MS, () => {
        this.#overdue(takeId);
      });
      this.#kept.set(takeId, { shown, until, timer });
    }
    this.#later(() => {
      this.#asks(take, shown);
    });
  }

  // -- The question

  /** The talk of the run whose page was shown, and of nobody's page the newest of the primary bot in that space. */
  #talkOf(r: Reader, { runId, space }: Pick<Take, 'runId' | 'space'>): Talk | null {
    // A run that was called in by another one has no talk with the owner.
    const root = runId === null ? null : readRun(r, readRun(r, runId).rootId);
    if (root !== null) return { threadId: root.threadId, bot: root.bot, space: root.space };
    const threadId = noticeThread(r, [space]);
    return threadId === null ? null : talkIn(r, threadId);
  }
  #asks(take: Take, shown: Shown | null): void {
    this.#p.store().tx((t) => {
      const talk = this.#talkOf(t, take);
      if (talk === null) return this.#forget(take.id);
      const seen = shown === null ? null : this.#p.keep.seen(t, talk, shown);
      if (seen === null) {
        this.#forget(take.id);
        return say(t, talk, { text: NOTHING });
      }
      const asked = this.#putCard(t, talk, { takeId: take.id, seen, n: 1 });
      const kept = this.#here(take.id);
      if (kept !== undefined) kept.asked = asked;
    });
  }
  #putCard(
    t: Tx,
    talk: Talk,
    { takeId, seen, n }: { takeId: string; seen: Seen; n: number },
  ): NonNullable<Kept['asked']> {
    const cardId = putQuestion(t, {
      // Each has a name of its own: the one before it is being answered while the next one is put.
      ...{ kind: SHOWN, asks: `${takeId} ${n}`, prompt: promptOf(seen), options: [SAVE, DROP] },
      ...{ threadId: talk.threadId, labels: labelsOf(talk), kept: { takeId } },
    });
    return { cardId, seen, n };
  }

  readonly question: QuestionKind = {
    inTalk: true,
    // Who may be somebody else teaches nothing. The card stays open for the owner.
    takes: (t, _, { deviceId }) => {
      const isTheirs =
        t.prepare('SELECT is_owners FROM devices WHERE id = ?').get([deviceId])?.['is_owners'] !== 0;
      if (!isTheirs) throw new XinuError('policy_blocked', 'only the owner decides what a bot learns');
    },
    over: (_, { kept, answer }) => (answer === DROP || this.#here(takeOf(kept)) !== undefined ? null : GONE),
    act: (t, card, { answer, kept }, { deviceId }) => {
      const takeId = takeOf(kept);
      const there = this.#here(takeId);
      const { threadId } = card;
      let next: Kept['asked'];
      // Once the answer holds. When it does not, the card is open again and what was shown is still there.
      this.#later(() => {
        const isOpen = (id: string): boolean =>
          this.#p.store().readTx((r) => r.prepare('SELECT state FROM cards WHERE id = ?').get([id]))?.[
            'state'
          ] === 'open';
        if (isOpen(card.id)) return;
        const now = this.#here(takeId);
        if (next !== undefined && now !== undefined && isOpen(next.cardId)) now.asked = next;
        else this.#forget(takeId);
      });
      const talk = talkIn(t, threadId);
      if (answer !== SAVE || there?.asked === undefined || talk === null)
        return void say(t, { threadId }, { text: 'All right, I have kept nothing of it.' });
      const { seen, n } = there.asked;
      const reply = this.#p.keep.learnShown(t, { ...talk, deviceId, tapped: true }, there.shown, seen);
      if (reply !== null && 'other' in reply) {
        say(t, talk, { text: OTHER });
        next = this.#putCard(t, talk, { takeId, seen: reply.other, n: n + 1 });
        return;
      }
      say(t, talk, reply ?? { text: NOTHING });
      if (reply !== null) saved(t, talk, reply.receipt);
    },
  };

  // -- Its end

  /** What was shown, while its half hour lasts. */
  #here(takeId: string): Kept | undefined {
    const kept = this.#kept.get(takeId);
    if (kept === undefined || this.#p.clock.now() < kept.until) return kept;
    this.#forget(takeId);
    return undefined;
  }
  #forget(takeId: string): void {
    this.#kept.get(takeId)?.timer.cancel();
    this.#kept.delete(takeId);
  }
  #overdue(takeId: string): void {
    const cardId = this.#kept.get(takeId)?.asked?.cardId;
    this.#forget(takeId);
    if (cardId === undefined) return;
    this.#safely(() => {
      this.#p.store().tx((t) => {
        if (t.prepare('SELECT state FROM cards WHERE id = ?').get([cardId])?.['state'] === 'open')
          takeBack(t, cardId);
      });
    });
  }
  /** Behind the transaction that is under way. */
  #later(work: () => void): void {
    void Promise.resolve().then(() => {
      this.#safely(work);
    });
  }
  /** An error can hold what was typed, so its words are in no log. */
  #safely(work: () => void): void {
    try {
      work();
    } catch (e) {
      this.#p
        .log()
        .info('tasks.shown', { failed: true, error: e instanceof XinuError ? e.code : 'internal' });
    }
  }
}

function talkIn(r: Reader, threadId: string): Talk | null {
  const row = r.prepare('SELECT bot, space FROM threads WHERE id = ?').get([threadId]);
  return row === undefined ? null : { threadId, bot: String(row['bot']), space: String(row['space']) };
}
const takeOf = ({ takeId }: JsonObject): string => (typeof takeId === 'string' ? takeId : '');
const labelsOf = ({ space }: Talk): Labels => ({
  ...{ spaces: [space], private: false, untrusted: false, privateSources: [] },
});
/** Everything that would be kept, in our own words. An example or a name from the page is in none of them. */
function promptOf({ task, old }: Seen): string {
  const [source] = task.sources;
  const place = source?.label ?? '';
  if (old !== null)
    return `I do that already, as **${old.title}**. Shall I search ${place} the way that you have just shown me?`;
  const needs = listed([...new Set(task.inputs.map(inputWords))]);
  const signsIn = source?.account === undefined ? '' : ' with your account';
  return `Shall I keep what you showed me as **${task.title}**? Each time I ask you for ${needs} and search ${place}${signsIn}. What you typed just now is not kept.`;
}
function say(
  t: Tx,
  { threadId }: Pick<Talk, 'threadId'>,
  { text, receipt }: Pick<Reply, 'text' | 'receipt'>,
): void {
  t.putMessage({
    ...{ role: 'bot', source: 'bot', origin: 'system', threadId },
    blocks: [{ type: 'text', text }, ...(receipt === undefined ? [] : [receipt])],
  });
}
