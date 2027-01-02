import { available, editedFiles, taskFolder } from '../pick/available.ts';
import type { Actor, CommitInfo, HomeFile, HomeRepo, HomeView } from '../../bots/home-repo.ts';
import { changesOf } from '../../bots/home-log.ts';
import { requireRoom } from '../../bots/rules-text.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { idMaker } from '../../ids.ts';
import { dayIn } from '../../memory/dates.ts';
import type { Clock } from '../../ports.ts';
import type { Reader } from '../../engine/rows.ts';
import type { BlobStore, Tx } from '../../store/index.ts';
import type { Source } from '../../vault/items.ts';
import { type ReplacedLine, offer } from '../../vault/replaced.ts';
import { revise } from '../pick/runs.ts';
import { STARTS_DO } from '../route/cues.ts';
import { type ReadStatement, namedTask, tasksAt } from '../route/read.ts';
import { spokenPlainly } from '../route/spoken.ts';
import { shownFile } from '../learned/book.ts';
import { isLearned } from '../learned/types.ts';
import { type MadeOfShown, isShownAgain, madeOfShown } from '../show/made.ts';
import type { Shown } from '../show/shown.ts';
import type { Home, Span, TaskJson } from '../schema/types.ts';
import { mayPickUp, notAgain } from './again.ts';
import {
  type Ask,
  type Asked,
  type Wish,
  asks,
  confirmed as confirmedOn,
  ruleOption,
  short,
  whichChange,
  whichOffer,
  whichRule,
  whichTask,
} from './asks.ts';
import { type Changed, changedBy, rulesBeside, sayRule } from './changed.ts';
import { changeOf, renamed, renaming, ruled, rulesMeant, takesBack, withoutRules } from './change.ts';
import { draftOf } from './draft.ts';
import { wordsAt } from './evidence.ts';
import { filesOf, folderOf, rootOf, spaceIn, spaceOf, taskAt, taskOf, takenNames, tasksOf } from './files.ts';
import { type Did, didBefore, didIn, madeFromRun, requireOnlyDone } from './from-run.ts';
import { filesBack, lastWordsOf, requireOwnFolder, takeBack } from './history.ts';
import { giveItem, placesOf, saysMore, takersOf } from './items.ts';
import { joined } from './join.ts';
import {
  type Named,
  forAllIn,
  keepersOf,
  othersIn,
  sayApplied,
  sayKept,
  sayOwnAgain,
  withoutKept,
} from './keepers.ts';
import {
  type Found,
  isAskedFirst,
  isLineId,
  meansIt,
  namesIt,
  nothingSaidOf,
  numbered,
  receiptOf,
  ruleAs,
  ruleIds,
  same,
  stepIds,
  tasksLike,
  tasksNamed,
  titled,
  titlesIn,
  withoutTitles,
} from './keep-parts.ts';
import { type Last, type Receipt, justDiscussed, lastOf } from './last.ts';
import type { Loss } from './loss.ts';
import { type Places, type Proposal, madeOf, requireFits } from './proposal.ts';
import { codesOf, withCodes } from './codes.ts';
import { doubtedCodes, learntLine, listed } from './receipt.ts';
import {
  type RuleLine,
  STANDING,
  bringsBackEnded,
  endedBy,
  rulesBack,
  rulesOf,
  withRuleLine,
  withoutRuleLine,
  withoutRuleLines,
} from './rules.ts';
import type { Offer } from './offered.ts';
import type { KeptItem, Said } from './said.ts';
import { sameTitle, titleTaken, takenTitle } from './titles.ts';
import { stricterIn, uncheckedIn } from './unchecked.ts';
import { type Undone, pointsAtWork, saysUndo } from './undoing.ts';
import { takesAway, takesRuleAway } from './evident.ts';
import { confirmed, confirmedForAll, itemIn, voiced } from './voice.ts';
import { isSameTask, shared } from './words.ts';

export type { Wish } from './asks.ts';
/** What was shown as a task, and the one that does the same already. */
export interface Seen extends MadeOfShown {
  old: TaskJson | null;
}

/** All that a yes to it would do. The number and the time that a new task gets are no part of that. */
const cardOf = ({ task, steps, old }: Seen): string =>
  JSON.stringify([
    ...[steps, task.sources.map((s) => [s.label, s.origin, s.account ?? null])],
    old === null ? { ...task, id: '', taughtAt: '' } : [old.id, old.name, old.title],
  ]);

/** Who is taught, and where it was said. */
export interface Where {
  bot: string;
  space: string;
  threadId: string;
  runId: string;
  deviceId: string;
  /** The owner has tapped for exactly this. */
  tapped?: true;
}
/** Whoever changes something: by a tap in a list, without a thread, or in what was said in one. */
type Who = Pick<Where, 'bot' | 'deviceId'> & Partial<Pick<Where, 'space' | 'threadId' | 'tapped'>>;
export interface Placed extends ReadStatement {
  messageId: string;
  /** Items of the vault that a task gets a reference to, and the tasks that can be meant. */
  gives?: { items: KeptItem[]; tasks: string[] };
  /** It may be a one-off request or a text meant for somebody else. */
  asks?: true;
  /** It needs no tap only because this task was taught right before it, which has to be so still when it is saved. */
  adds?: string;
  /** The offered values that these words take, and whether they surely do. */
  uses?: { offers: Offer[]; isSure: boolean };
  /** Of an undo: which of the last changes the model takes it for, by its number in the note. */
  change?: number;
}
/** What the bot says, what stands under it, and what it asks. */
export interface Reply {
  text: string;
  receipt?: Receipt;
  /** Of an answer to more than one change. */
  more?: Receipt[];
  ask?: Ask;
  home: Home;
  /** The id of the task. */
  task?: string;
}
/** What a statement comes to: something to do, or a question first. `asks`: these words are done only after a tap. */
export type Doing = { wish: Wish; asks?: true } | { reply: Reply };
type Plan = (t: Tx) => Reply;
export interface KeepParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  home: () => HomeRepo;
  /** The results of what a run did. */
  blobs: () => Pick<BlobStore, 'readNow'>;
  places: (r: Reader, bot: string, space: string) => Places;
  /** A value of the vault that a newer one took the place of holds again. True: the newer one is offered again. */
  takeValueBack: (t: Tx, item: string, source: Source) => boolean;
  /** The bots that work, as the owner calls them. */
  bots: (r: Reader) => Named[];
  /** "Use this one": what the thread is told of it. */
  useOffered: (t: Tx, item: string, source: Source) => ReplacedLine;
}

/** One unread part could be the limit on everything else in the message, or say that nothing is to go. */
function requireRead(said: readonly Said[]): void {
  if (said.some((s) => s.hasUnread === true))
    throw new XinuError('invalid_argument', 'part of the instruction is still in the vault', {
      unread: true,
    });
}

const reply = (a: Asked | null): Doing | null => (a === null ? null : { reply: a });
/** Work that people order every day. Said of a thing with the name of a task it is that work (R-529). */
const ORDINARY = /(?<!\p{L})(?:cancel|call off|drop|call|return|change|switch|book|stop)(?!\p{L})/u;
const OF_A_TASK =
  /(?<!\p{L})(?:tasks?|rules?|for good|any ?more|no longer|never|from now on|ever again|aufgabe|regel|tarea|regla)(?!\p{L})/u;
const UNLEARNS = /(?<!\p{L})(?:forget|unlearn|vergiss|olvida|oublie)(?!\p{L})/u;

/** Writes what the owner taught, each time as one commit of theirs, in the transaction of whoever answers them. */
export class Keep {
  readonly #p: KeepParts;
  constructor(p: KeepParts) {
    this.#p = p;
  }

  /** The tasks and rules that a statement can touch, and what "that" means in this thread. */
  around(r: Reader, w: Pick<Where, 'bot' | 'space' | 'threadId'>) {
    const view = available(r, this.#p.home());
    const tasks = tasksOf(view, w.bot, w.space);
    const last = lastOf(r, w.threadId, w.bot);
    const recent = tasks.find((t) => t.id === last.task)?.name ?? null;
    return { view, tasks, last: { ...last, task: recent }, rules: rulesOf(view, w.bot, w.space) };
  }

  /**
   * One explicit order moves the whole folder. Its space in SKILL.md is unchanged. The ways at the sites do not come along:
   * in a change of the owner's they would pass for ones that the owner has shown, so code proves them anew.
   */
  share(t: Tx, w: Where & { id: string }): Reply {
    const { view, tasks } = this.around(t, w);
    const previous = justDiscussed(t, w.threadId, w.bot, w.id);
    const task = tasks.find((x) => x.id === previous);
    if (view === null || task === undefined)
      return { home: 'task', text: 'Which task should all your bots have?' };
    const from = folderOf(w.bot, task.name);
    const to = 'skills/' + task.name;
    if (view.list(to).length > 0)
      return { home: 'task', text: 'There is already a shared skill with that name.' };
    const files = view.list(from).flatMap((path) => {
      const text = view.read(path);
      if (text === null) throw new XinuError('conflict', 'The task changed while it was being shared.');
      const gone = { path, text: null };
      return isLearned(path) ? [gone] : [gone, { path: to + path.slice(from.length), text }];
    });
    const info = this.#commit(t, w, 'edit', files);
    return {
      home: 'task',
      task: task.id,
      receipt: receiptOf('changed', info, task),
      text: `All your bots in this space can now do **${task.title}**.`,
    };
  }

  /** What the last answer changed, as it is called, in the order in which a number means one of them. */
  changed(r: Reader, w: Pick<Where, 'bot' | 'space'>, last: Pick<Last, 'together'>): string[] {
    return this.#changesOf(r, w, last).map((c) => c.name);
  }
  /** In the order in which the owner read them, so that "the first one" is the first. */
  #changesOf(r: Reader, w: Pick<Where, 'bot' | 'space'>, last: Pick<Last, 'together'>): Changed[] {
    return last.together
      .map((x) => changedBy(this.#p.home(), r, { ...w, bots: this.#p.bots(r) }, x))
      .reverse();
  }

  /** What was done last in a talk before a message of the owner. */
  didBefore(r: Reader, w: Pick<Where, 'threadId'>, messageId: string): Did | null {
    return didBefore(r, this.#p.blobs(), w.threadId, messageId);
  }
  didIn(r: Reader, w: Pick<Where, 'threadId'>, runId: string): Did | null {
    return didIn(r, this.#p.blobs(), w.threadId, runId);
  }

  /** The task that teaching the same once more would change (rule 12 of the lane). */
  sameAs(tasks: readonly TaskJson[], made: TaskJson): TaskJson | null {
    const of = (t: TaskJson) => ({ when: t.when, title: t.title, places: t.sources.map((s) => s.label) });
    return (
      tasks.find((t) => sameTitle(t.title, made.title)) ??
      tasks.find((t) => isSameTask(of(t), of(made))) ??
      null
    );
  }

  /**
   * What one statement does. It writes nothing. Null: the words do not say it, whoever thinks so. A statement that is
   * not `sure` comes from the model that answers, and code still holds the words against what it wants.
   */
  plan(r: Reader, w: Where, said: readonly Said[], s: Placed): Doing | null {
    const at: Span = { messageId: s.messageId, start: s.start, end: s.end };
    if (s.act !== undefined) return this.#act(r, w, said, s, at);
    const { home } = s;
    if (s.uses !== undefined) return this.#using(s.uses);
    if (s.gives !== undefined) return this.#giving(r, w, said, at, s.gives);
    const { tasks } = this.around(r, w);
    const task = tasks.find((x) => x.name === s.task);
    if ((home === 'task' || home === 'task_rule') && pointsAtWork(wordsAt(said, at))) {
      const did = this.didBefore(r, w, at.messageId);
      const known = tasks.find((x) => x.id === did?.task);
      if (known !== undefined) return { reply: iDoThat(known) };
      // Of these words alone nothing could be learnt.
      return did === null ? { reply: { text: WHICH_WORK, home } } : { wish: { do: 'learn', ...at } };
    }
    if (home === 'task')
      return { wish: { do: 'learn', ...at, ...(task === undefined ? {} : { task: task.id }) } };
    if (home === 'task_rule' && s.task === undefined) {
      const like = tasks.filter((x) => tasksAt(wordsAt(said, at), [known(x)]).length > 0);
      const wish = (x: TaskJson): Wish => ({ do: 'say', ...at, task: x.id });
      return reply(whichTask(like.length > 0 || s.sure ? like : tasks, 'Which one is that for?', wish));
    }
    if (home === 'task_rule' && task !== undefined)
      return this.#change(r, w, said, at, task) === null
        ? null
        : { wish: { do: 'say', ...at, task: task.id } };
    if (home === 'bot_rule' || home === 'all_bots_rule') return { wish: { do: 'rule', home, ...at } };
    return null;
  }

  /** Decide once, before doing the work. A clear order still holds after a page was read (R-709). */
  carryOut(
    t: Tx,
    w: Where,
    said: readonly Said[],
    s: Pick<Placed, 'sure' | 'asks' | 'messageId'>,
    doing: Doing,
    proposal: Proposal | null,
  ): Reply | null {
    if ('reply' in doing) return doing.reply;
    const { wish } = doing;
    // What takes away, renames or takes back names no words in its wish. It is of the message that asked for it.
    const from = 'messageId' in wish ? [s.messageId, wish.messageId] : [s.messageId];
    if (wish.do !== 'nothing') requireRead(said.filter((x) => from.includes(x.messageId)));
    if ((w.tapped !== true && doing.asks === true) || isAskedFirst(w, s))
      return this.#confirm(t, w, said, wish);
    try {
      return t.savepoint(() => this.#do(t, w, said, wish, proposal));
    } catch (e) {
      const title = takenTitle(e);
      if (title === null) throw e;
      return { text: `There is a **${title}** already. Do you mean that one?`, home: 'task' };
    }
  }
  /**
   * What the owner chose on a card, with the words of its button. Null: nothing is to be done. `messageId`: the message
   * that the card asks about. A tap says yes to what was shown, and what was not read of that message was not.
   */
  chosen(
    t: Tx,
    w: Where,
    on: { wish: Wish; option: string; messageId: string },
    said: (messageIds: string[]) => Said[],
  ): Reply | null {
    const { messageId } = on;
    const wish = this.#shownRule(t, w, on.wish, on.option);
    if (wish.do === 'nothing') return null;
    const own = said('messageId' in wish ? [messageId, wish.messageId] : [messageId]);
    return this.carryOut(t, { ...w, tapped: true }, own, { sure: true, messageId }, { wish }, null);
  }
  /** Whether a button still has what it was made for. */
  isThere(r: Reader, w: Where, { wish, option }: { wish: Wish; option: string }): boolean {
    if (wish.do === 'drop_rule') {
      const shown = this.#shownRule(r, w, wish, option);
      return shown.do === 'drop_rule' && this.#ruleOf(r, w, shown) !== null;
    }
    const needs = wish.do === 'say' || wish.do === 'give' || wish.do === 'drop_task' || wish.do === 'rename';
    return !needs || this.around(r, w).tasks.some((x) => x.id === wish.task);
  }
  /**
   * A card from before rules were called by their words has a name on it that no rule has any more, and the words on its
   * button. They say which one is meant when exactly one rule has them, and none was cut short.
   */
  #shownRule(r: Reader, w: Where, wish: Wish, option: string): Wish {
    if (wish.do !== 'drop_rule' || wish.task === undefined || isLineId(wish.rule)) return wish;
    const task = this.around(r, w).tasks.find((x) => x.id === wish.task);
    if (task === undefined || option.includes('…')) return wish;
    const ids = ruleIds(task.rules);
    const [only, ...others] = task.rules.flatMap((x, i) =>
      ruleOption({ task, rule: '', words: x.words }) === option ? [ids[i] ?? ''] : [],
    );
    return only === undefined || others.length > 0 ? wish : { ...wish, rule: only };
  }
  #confirm(t: Reader, w: Where, said: readonly Said[], wish: Wish): Reply {
    let loss: Loss | undefined;
    const { tasks } = this.around(t, w);
    const task = 'task' in wish ? tasks.find((x) => x.id === wish.task) : undefined;
    const rule = wish.do === 'drop_rule' ? this.#ruleOf(t, w, wish) : null;
    if (task !== undefined && this.#endsTask(t, w, wish)) loss = { tasks: [task.title], words: [] };
    return confirmedOn(wish, {
      ...{ words: 'messageId' in wish ? wordsAt(said, wish) : '' },
      ...(task === undefined ? {} : { title: task.title }),
      ...(rule === null ? {} : { rule }),
      ...(loss === undefined ? {} : { loss }),
    });
  }
  #do(t: Tx, w: Where, said: readonly Said[], wish: Wish, proposal: Proposal | null): Reply | null {
    const task = 'task' in wish ? this.around(t, w).tasks.find((x) => x.id === wish.task) : undefined;
    switch (wish.do) {
      case 'nothing':
        return null;
      case 'learn':
        return this.#learn(t, w, said, placeOf(wish), proposal, wish.task);
      case 'say':
        return task === undefined ? null : (this.#change(t, w, said, placeOf(wish), task)?.(t) ?? null);
      case 'rule':
        return this.#rule(t, w, said, placeOf(wish), wish.home);
      case 'give': {
        const at = placeOf(wish);
        const items = said.flatMap((s) => s.items.filter((i) => i.start >= at.start && i.end <= at.end));
        return task === undefined
          ? null
          : (this.#give(t, w, said, at, { items, task }, wish.source)?.(t) ?? null);
      }
      case 'drop_task':
        return task === undefined ? null : this.remove(t, w, task.id);
      case 'rename':
        return task === undefined ? null : this.rename(t, w, task, wish.to);
      case 'drop_rule': {
        const found = this.#ruleOf(t, w, wish);
        if (found !== null) return this.#drop(t, w, found);
        // A tap is answered, also when what it was for is gone.
        return w.tapped === true ? goneRule(wish.task, task) : null;
      }
      case 'undo': {
        const { task: id, version } = wish;
        if (id === undefined) return this.#said(t, () => this.undoRule(t, w, version), 'That rule');
        return this.#said(t, () => this.undo(t, w, id, version), task?.title ?? 'That');
      }
      case 'undo_all':
        return inOne(wish.of.flatMap((x) => this.#do(t, w, said, x, null) ?? []));
      case 'use_value':
        return this.#said(
          t,
          () => ({ ...this.#p.useOffered(t, wish.item, wish.source), home: 'vault' }),
          'the vault',
        );
      case 'undo_value':
        return this.#said(
          t,
          () => {
            const isOffered = this.#p.takeValueBack(t, wish.item, wish.source);
            return {
              ...{ text: 'Done. What you had in the vault before holds again.', home: 'vault' as const },
              ...(isOffered ? { receipt: offer(wish.item, wish.source) } : {}),
            };
          },
          'the vault',
        );
    }
  }
  #ruleOf(r: Reader, w: Where, wish: { task?: string; rule: string }): Found | null {
    const { tasks, rules } = this.around(r, w);
    if (wish.task !== undefined) {
      const task = tasks.find((x) => x.id === wish.task);
      const rule = task === undefined ? undefined : ruleAs(task, wish.rule);
      return task === undefined || rule === undefined ? null : { task, rule: wish.rule, words: rule.words };
    }
    const line = rules.find((x) => x.line === wish.rule);
    return line === undefined ? null : { line, rule: line.line, words: line.words };
  }

  #using({ offers, isSure }: NonNullable<Placed['uses']>): Doing | null {
    const [first] = offers;
    if (first === undefined) return null;
    if (isSure) return { wish: { do: 'use_value', item: first.item, source: first.source } };
    return reply(whichOffer(offers));
  }

  // Teaching.

  #learn(t: Tx, w: Where, said: readonly Said[], at: Span, proposal: Proposal | null, known?: string): Reply {
    if (pointsAtWork(wordsAt(said, at))) return this.#learnDone(t, w, at.messageId, proposal);
    const { view, tasks } = this.around(t, w);
    const own = said.filter((s) => s.messageId === at.messageId);
    const places = this.#p.places(t, w.bot, w.space);
    const now = this.#p.clock.now();
    const id = this.#newTask();
    const o = { id, places, at: now, taken: takenNames(view, w.bot), madeBy: 'owner' as const, whole: [at] };
    const { task: read, notSure } = madeOf(proposal ?? draftOf(own, [at]), own, o);
    const { task } = withCodes(t, w.space, read);
    const old =
      (known === undefined ? undefined : tasks.find((x) => x.id === known)) ?? this.sameAs(tasks, task);
    if (old != null) {
      const { task: more } = withCodes(t, w.space, joined(old, task));
      requireFits(more);
      if (same(old, more)) return iDoThat(old);
      const isMore = this.#isBeingTaught(t, w, old);
      const info = this.#write(t, w, more, 'edit');
      const unchecked = uncheckedIn(old, more);
      const codes = codesOf(t, w.space, more);
      const open = [...notSure, ...doubtedCodes(codes)];
      if (isMore)
        return {
          ...{ text: learntLine(more, codes), home: 'task' as const, task: old.id },
          receipt: receiptOf('learnt', info, more, open, unchecked),
        };
      return {
        text: `Done. ${learntLine(more, codes).replace(/^Learnt as /u, 'I changed ')}`,
        home: 'task' as const,
        ...{ task: old.id, receipt: receiptOf('changed', info, more, open, unchecked) },
      };
    }
    const info = this.#write(t, w, task, 'create');
    const codes = codesOf(t, w.space, task);
    const open = [...notSure, ...doubtedCodes(codes)];
    return {
      ...{ text: learntLine(task, codes), home: 'task' as const, task: task.id },
      receipt: receiptOf('learnt', info, task, open, uncheckedIn(null, task)),
    };
  }

  /**
   * A code that the owner keeps by now goes to the places of their tasks that they use one at and that have none (rule
   * 108). It is one change of theirs with its Undo, and nothing is said of a task that had it.
   */
  codeSaid(t: Tx, w: Where, item: string): Reply[] {
    return this.around(t, w).tasks.flatMap((task): Reply[] => {
      const { task: now, isNew } = withCodes(t, w.space, task, item);
      if (!isNew) return [];
      const info = this.#write(t, { ...w, tapped: true }, now, 'edit');
      return [{ text: '', home: 'task', task: task.id, receipt: receiptOf('changed', info, now) }];
    });
  }

  /** The owner goes on teaching it: its first receipt is all that was answered, so the next one says the whole of it. */
  #isBeingTaught(r: Reader, w: Where, task: TaskJson): boolean {
    const { last } = this.around(r, w);
    return last.isFresh && last.receipt?.change === 'learnt' && last.receipt.task === task.id;
  }

  /** "Save what you just did": a task by the record of the last work and the words that asked for it (rule 39). */
  #learnDone(t: Tx, w: Where, messageId: string, proposal: Proposal | null): Reply {
    const did = this.didBefore(t, w, messageId);
    if (did === null) return { text: WHICH_WORK, home: 'task' };
    const { task, notSure, old } = this.#fromRun(t, w, did, proposal, 'owner');
    if (old !== null) return iDoThat(old);
    const info = this.#write(t, w, task, 'create');
    const codes = codesOf(t, w.space, task);
    const open = [...notSure, ...doubtedCodes(codes)];
    return {
      ...{ text: learntLine(task, codes), home: 'task' as const, task: task.id },
      receipt: receiptOf('learnt', info, task, open, uncheckedIn(null, task)),
    };
  }
  /**
   * Work that went well becomes a task by itself, with one quiet line (R-371, point 8). Null: there is one for it, the
   * owner took the same back lately, or the bot has picked one up within the last day.
   */
  pickUp(t: Tx, w: Where, did: Did, proposal: Proposal | null): Reply | null {
    const now = this.#p.clock.now();
    if (hasPickedUp(t, w.bot, now - DAY_MS)) return null;
    const { task, notSure, old } = this.#fromRun(t, w, did, proposal, 'bot');
    if (old !== null || !mayPickUp(t, w.bot, task, now)) return null;
    const by: Actor = { kind: 'bot', bot: w.bot, runId: did.runId };
    const info = this.#commit(t, w, 'create', filesOf(w.bot, task, w.space), { by });
    return {
      ...{ text: '', home: 'task' as const, task: task.id },
      receipt: receiptOf('picked_up', info, task, notSure),
    };
  }
  /** What a recording of the owner comes to, and the task that does the same already. It writes nothing. */
  seen(r: Reader, w: Pick<Where, 'bot' | 'space' | 'threadId'>, shown: Shown): Seen | null {
    const { view, tasks } = this.around(r, w);
    const now = this.#p.clock.now();
    const mine = (this.#p.places(r, w.bot, w.space).accountsAt?.(shown.origin) ?? []).filter((a) => a.isMine);
    const [account] = shown.hasSecret && mine.length === 1 ? mine : [];
    const o = {
      ...{ id: this.#newTask(), at: now, today: dayIn(now, ownerZone(r)) },
      ...{ taken: takenNames(view, w.bot), titles: tasks.map((x) => x.title) },
      ...(account === undefined ? {} : { account: account.account }),
    };
    const made = madeOfShown(shown, o);
    if (made === null) return null;
    return { ...made, old: tasks.find((x) => isShownAgain(x, made.task)) ?? null };
  }
  /**
   * The owner has said yes to what they showed (R-385), as `read` says it, which stood on their card. When it would come to
   * something else by now, nothing is kept, and what it comes to is given back for a card of its own. The way that they went is kept beside the task as steps that nobody
   * has proved, so code goes them alone only once they gave the same rows as a model read (rule 102).
   */
  learnShown(
    t: Tx,
    w: Who & Pick<Where, 'space' | 'threadId'>,
    shown: Shown,
    read: Seen,
  ): Reply | { other: Seen } | null {
    const seen = this.seen(t, w, shown);
    if (seen === null) return null;
    if (cardOf(seen) !== cardOf(read)) return { other: seen };
    const { steps, open, old } = read;
    const task = old ?? seen.task;
    const view = this.#p.home().view(t);
    const at = {
      folder: old === null ? folderOf(w.bot, task.name) : taskFolder(view, w.bot, old.name),
      origin: task.sources[0]?.origin ?? shown.origin,
    };
    const way = steps === null ? [] : [shownFile(view, at, { origin: shown.origin, steps })];
    if (old !== null) {
      if (way.length === 0) return iDoThat(old);
      const info = this.#commit(t, w, 'edit', way);
      return {
        ...{ text: `Done. In **${old.title}** I go there the way that you have shown me.`, home: 'task' },
        ...{ task: old.id, receipt: receiptOf('changed', info, old) },
      };
    }
    const info = this.#commit(t, w, 'create', [...filesOf(w.bot, task, w.space), ...way]);
    return {
      ...{ text: learntLine(task, codesOf(t, w.space, task)), home: 'task', task: task.id },
      receipt: receiptOf('learnt', info, task, open),
    };
  }
  #fromRun(t: Tx, w: Where, did: Did, proposal: Proposal | null, madeBy: TaskJson['madeBy']) {
    const { view, tasks } = this.around(t, w);
    const now = this.#p.clock.now();
    requireRead(did.said);
    const made = madeFromRun(proposal ?? draftOf(did.said, []), did, {
      ...{ id: this.#newTask(), places: this.#p.places(t, w.bot, w.space), at: now, madeBy },
      ...{ taken: takenNames(view, w.bot), today: dayIn(now, ownerZone(t)) },
    });
    requireOnlyDone(made.task, did);
    return { ...made, old: this.sameAs(tasks, made.task) };
  }
  readonly #newTask = (): string => this.#p.newId('tsk').toLowerCase().replace('_', '-');

  #change(r: Reader, w: Where, said: readonly Said[], at: Span, task: TaskJson): Plan | null {
    const words = wordsAt(said, at);
    const about = { home: 'task_rule' as const, task: task.id };
    let to;
    try {
      to = changeOf(task, said, at, this.#p.places(r, w.bot, w.space));
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'invalid_argument') throw e;
      return () => ({ ...about, text: `I could not add that to **${task.title}**: ${e.message}.` });
    }
    if (to === null) {
      const which = whichRule(this.#rulesLike(r, w, words, task.name), 'task_rule');
      return which === null ? null : () => which;
    }
    if (same(task, to.task)) return () => ({ ...about, text: `That is so already in **${task.title}**.` });
    const { line, task: now } = to;
    const [stricter, unchecked] = [stricterIn(task, now), uncheckedIn(task, now)];
    // "Fares on Farefinch too." adds to what is being taught. "Add Farefinch" is an order to change it.
    const isMore =
      now.sources.length > task.sources.length &&
      now.rules.length === task.rules.length &&
      !STARTS_DO.test(words.trim().toLowerCase()) &&
      this.#isBeingTaught(r, w, task);
    if (isMore)
      return (t) => ({
        ...{ ...about, text: learntLine(now, codesOf(t, w.space, now)) },
        receipt: receiptOf('learnt', this.#write(t, w, now, 'edit'), now, stricter, unchecked),
      });
    return (t) => ({
      ...{ ...about, text: `Done. ${line}` },
      receipt: receiptOf('changed', this.#write(t, w, now, 'edit'), now, stricter, unchecked),
    });
  }

  /** The tasks that a statement gives what it put into the vault. */
  takers(r: Reader, w: Pick<Where, 'bot' | 'space' | 'threadId'>, words: string, s: ReadStatement): string[] {
    const { tasks, last } = this.around(r, w);
    return takersOf(words, s, tasks, last.task).map((x) => x.name);
  }
  #giving(
    r: Reader,
    w: Where,
    said: readonly Said[],
    at: Span,
    gives: { items: KeptItem[]; tasks: string[] },
  ): Doing | null {
    const tasks = this.around(r, w).tasks.filter((x) => gives.tasks.includes(x.name));
    const [task, ...more] = tasks;
    if (task === undefined) return null;
    if (more.length > 0)
      return reply(whichTask(tasks, 'Which one is that for?', (x) => ({ do: 'give', ...at, task: x.id })));
    return this.#give(r, w, said, at, { items: gives.items, task }) === null
      ? null
      : { wish: { do: 'give', ...at, task: task.id } };
  }
  #give(
    r: Reader,
    w: Where,
    said: readonly Said[],
    at: Span,
    gives: { items: KeptItem[]; task: TaskJson },
    source?: string,
  ): Plan | null {
    const { task } = gives;
    const words = wordsAt(said, at);
    const sources = task.sources.map((x) => ({ ...x }));
    const placed = gives.items.filter((i) => {
      const chosen = sources.filter((x) => x.id === source);
      return giveItem(said, at.messageId, i, chosen.length > 0 ? chosen : sources);
    });
    if (placed.length < gives.items.length && sources.length > 0) {
      const options = sources.map((x): [string, Wish] => [
        short(voiced(x.label)),
        { do: 'give', ...at, task: task.id, source: x.id },
      ]);
      const which = asks('task_rule', `Where in ${task.title} do I use it?`, options);
      return which === null ? null : () => which;
    }
    const hasMore = saysMore(words, task, gives.items) || placed.length < gives.items.length;
    const next = { ...task, sources };
    const now = hasMore ? ruled(next, said, at) : next;
    const about = { home: 'task_rule' as const, task: task.id };
    const places = sources.filter((x) => gives.items.some((i) => x.items?.includes(i.item)));
    const what = listed(gives.items.map((i) => itemIn(words, i.title)));
    const elsewhere = places
      .map((x) => nameOf(x))
      .filter((x) => !what.toLowerCase().includes(x.toLowerCase()));
    const where = elsewhere.length === 0 ? '' : ` at ${listed(elsewhere)}`;
    if (same(task, now)) {
      // The reference is there already. A new value came to the item that it names, so the next run uses that.
      const isNew = gives.items.some((i) => isNewValue(r, at.messageId, i.item));
      const text = isNew
        ? // That the older value was replaced stands above this, with its Undo (`vault/replaced.ts`).
          `Done. **${task.title}** uses ${what.replace(/^your /u, 'your new ')}${where} from now on.`
        : `That is so already in **${task.title}**.`;
      return () => ({ ...about, text });
    }
    return (t) => ({
      ...{ ...about, text: `Done. I use ${what}${where} from now on.` },
      receipt: receiptOf('changed', this.#write(t, w, now, 'edit'), now, [], uncheckedIn(task, now)),
    });
  }

  #rule(t: Tx, w: Where, said: readonly Said[], at: Span, home: 'bot_rule' | 'all_bots_rule'): Reply {
    const words = wordsAt(said, at);
    if (takesBack(words)) {
      // "You don't have to answer in German any more": the rule goes, and no second one says the contrary.
      const like = rulesOf(this.#p.home().view(t), w.bot, w.space).filter(
        (r) => shared(words, r.words) >= 0.5,
      );
      if (like.length === 1 && like[0] !== undefined) return this.#dropLine(t, w, like[0]);
    }
    const now = this.#p.clock.now();
    const time = new Intl.DateTimeFormat('en-GB', {
      timeZone: ownerZone(t),
      hour: '2-digit',
      minute: '2-digit',
    });
    const line = { time: time.format(now), space: w.space, words, messageId: at.messageId };
    const view = this.#p.home().view(t);
    // "Answer in English" ends "answer in German": two lines that say the contrary would leave it to chance.
    const ended = endedBy(view, w.bot, home, line);
    const files = [
      withRuleLine(view, w.bot, home, line, ended),
      ...withoutRuleLines(
        view,
        w.bot,
        ended.filter((x) => x.home !== home),
      ),
    ];
    try {
      const info = this.#commit(t, w, 'edit', files);
      const no = ended.map((x) => ` ${holdsNoMore(x)}`).join('');
      const text = `Done. ${home === 'all_bots_rule' ? confirmedForAll(words) : confirmed(words)}${no}`;
      const version = info.changeId;
      const receipt: Receipt = { type: 'receipt', change: 'rule', version, lines: [] };
      const keepers =
        home === 'all_bots_rule' ? keepersOf(this.#p.home().view(t), this.#p.bots(t), words) : [];
      if (keepers.length === 0) return { text, home, receipt };
      // Nobody is asked first: the narrower rule holds for these, and one tap gives them the new one (R-529, point 5).
      const kept: Receipt = { ...receipt, change: 'kept_own', messageId: at.messageId };
      return { text: `${text} ${sayKept(keepers, w.bot)}`, home, receipt, more: [kept] };
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'invalid_argument' || e.details?.['limit'] === undefined)
        throw e;
      return {
        text:
          home === 'all_bots_rule'
            ? 'The list of your rules for all bots is full, so I did not add this one. Take one out first.'
            : 'The list of your rules for me is full, so I did not add this one. Take one out first.',
        home,
        receipt: { type: 'receipt', change: 'rule', lines: [{ text: 'Your rules', action: 'open_list' }] },
      };
    }
  }

  // What takes away, renames and takes back: it goes to the home of what it touches.

  #act(r: Reader, w: Where, said: readonly Said[], s: Placed, at: Span): Doing | null {
    const { tasks, last } = this.around(r, w);
    const words = wordsAt(said, at);
    const plain = spokenPlainly(words);
    const task = tasks.find((x) => x.name === s.task);
    if (s.act === 'undo') return this.#undo(r, w, s, words, task ?? null, last);
    if (s.act === 'rename') return this.#renaming(tasks, words, s, last.task);
    const named = tasksNamed(tasks, words);
    if (s.home === 'task') {
      // Whoever says which one it is may be wrong where the words fit several and name none.
      const alike = s.sure || named.length > 0 ? [] : tasksLike(tasks, words);
      const like = task === undefined ? tasksLike(tasks, words) : alike.length > 1 ? alike : [task];
      const [only] = like;
      const which = (of: readonly TaskJson[]): Doing | null =>
        reply(whichTask(of, 'Which one should I forget?', (x) => ({ do: 'drop_task', task: x.id })));
      if (only === undefined || like.length > 1) return which(like.length === 0 ? tasks : like);
      const wish: Wish = { do: 'drop_task', task: only.id };
      if (s.sure) return { wish };
      // The model says which task it is and that it is to go. The words have to say both, of this very task, or the owner
      // is asked: by a card with each one that can be meant where they name another.
      const isNamed = meansIt(tasks, words, only);
      const asked = (): Doing | null =>
        isNamed || named.length === 0 ? { wish, asks: true } : which([...new Set([...named, only])]);
      if (OF_A_TASK.test(plain) && takesAway(words)) return isNamed ? { wish } : asked();
      // "Cancel the rental car" is work, and whoever takes it for a removal is wrong (R-529).
      // Where the words may be a text for somebody else, the owner says which it is.
      if (ORDINARY.test(plain)) return s.asks === true ? asked() : null;
      return UNLEARNS.test(plain) && takesAway(words) && isNamed ? { wish } : asked();
    }
    const isClear = s.sure || takesRuleAway(words);
    const removes = (wish: Wish): Doing => (isClear ? { wish } : { wish, asks: true });
    // "Forget that rule": the one that was said last.
    if (nothingSaidOf(words) && last.receipt?.change === 'rule') {
      const wish: Wish = { do: 'undo', version: last.receipt.version };
      // That one is of the bot, and the words name a task.
      return named.length > 0 ? { wish, asks: true } : removes(wish);
    }
    // The words say whose rule it is, whatever the model says. Only where that task has none like it can another be meant.
    const its = named.length === 1 ? named[0] : task;
    const isScoped = its !== undefined && namesIt([its], words, its.name);
    const own = isScoped ? this.#rulesLike(r, w, words, its.name) : [];
    const like = own.length > 0 ? own : this.#rulesLike(r, w, words);
    const [only] = like;
    if (only !== undefined && like.length === 1) {
      const wish: Wish = {
        ...{ do: 'drop_rule', rule: only.rule },
        ...(only.task === undefined ? {} : { task: only.task.id }),
      };
      // A rule of another task than the one that the words name, or one of the bot or of all bots.
      const isOfNamed = named.some((x) => x.id === only.task?.id);
      const isOfOther = (isScoped && own.length === 0) || (named.length > 0 && !isOfNamed);
      return isOfOther ? { wish, asks: true } : removes(wish);
    }
    return reply(whichRule(like, s.home));
  }
  /**
   * The same look at the words as before a removal, whoever says that they take something back (R-529). Right after the
   * answer that changed something, words that take back in any way are of that change, and of all that it changed.
   */
  #undo(
    r: Reader,
    w: Where,
    s: Pick<Placed, 'sure' | 'change'>,
    words: string,
    task: TaskJson | null,
    last: Last,
  ): Doing | null {
    const isNamed = task !== null && namesIt([task], words, task.name);
    const { isFresh } = last;
    // A quiet suggestion follows the work itself. A bare “that” can mean either the work or
    // the suggestion. A named removal still goes through at once.
    const pickedUp =
      last.receipt?.change === 'picked_up' && !isNamed && !OF_A_TASK.test(spokenPlainly(words));
    const names = task === null ? [] : titlesIn([task]);
    const changes = this.#changesOf(r, w, last);
    const read = saysUndo(words, { names, changes, isFresh });
    const { says, of }: Undone = s.sure ? { ...read, says: 'yes' } : read;
    if (says === 'no') return null;
    if (changes.length > 0 && (!isNamed || of.length > 0)) {
      // What they name, else what the model picked where they may mean it, else all that the last answer changed.
      const picked = s.change === undefined ? undefined : changes[s.change - 1];
      const isPicked = of.length === 0 && says === 'ask' && picked !== undefined;
      const meantBy =
        of.length > 0 ? changes.filter((_, i) => of.includes(i)) : isPicked ? [picked] : changes;
      // The newest first, since it may stand on an older one.
      const [first, ...more] = meantBy.map((c) => c.wish).reverse();
      if (first === undefined) return null;
      const all: Wish = more.length === 0 ? first : { do: 'undo_all', of: [first, ...more] };
      if (says === 'ask' && more.length > 0) return reply(whichChange(meantBy, all));
      const isOther = of.length > 0 && picked !== undefined && !meantBy.includes(picked);
      const plain = spokenPlainly(words);
      const isEnough = isFresh || !this.#endsTask(r, w, all) || OF_A_TASK.test(plain) || UNLEARNS.test(plain);
      return pickedUp || says === 'ask' || isOther || !isEnough ? { wish: all, asks: true } : { wish: all };
    }
    const doing = this.#undoing(r, w, task, last.receipt);
    if (doing === null || !('wish' in doing)) return doing;
    if (pickedUp) return { ...doing, asks: true };
    if (s.sure) return doing;
    const plain = spokenPlainly(words);
    const isOther = task !== null && !isNamed && task.id !== last.receipt?.task;
    const isOfLast = isFresh && task?.id === last.receipt?.task;
    const isEnough =
      isOfLast || !this.#endsTask(r, w, doing.wish) || OF_A_TASK.test(plain) || UNLEARNS.test(plain);
    return says === 'ask' || isOther || !isEnough ? { ...doing, asks: true } : doing;
  }
  /** Whether nothing is left of a task once this is taken back. */
  #endsTask(r: Reader, w: Pick<Where, 'bot'>, wish: Wish): boolean {
    if (wish.do !== 'undo' || wish.task === undefined) return false;
    const home = this.#p.home();
    return (
      taskOf(available(r, home, home.sides(r, wish.version).before), w.bot, wish.task) === null &&
      taskOf(available(r, home), w.bot, wish.task) !== null
    );
  }
  /** The last change of a task, or what was answered last. The card keeps which one, whatever comes after it. */
  #undoing(
    r: Reader,
    w: Where,
    task: TaskJson | null,
    receipt: (Receipt & { version: string }) | null,
  ): Doing | null {
    if (task !== null && task.id !== receipt?.task) {
      const folder = taskFolder(this.#p.home().view(r), w.bot, task.name);
      const version = lastWordsOf(r, folder)?.changeId;
      return version === undefined ? null : { wish: { do: 'undo', task: task.id, version } };
    }
    if (receipt === null) return null;
    const { task: of, version } = receipt;
    return { wish: { do: 'undo', version, ...(of === undefined ? {} : { task: of }) } };
  }
  /** Which one gets the name is what stands before the "to", and never the task that has that name already. */
  #renaming(tasks: readonly TaskJson[], words: string, s: Placed, recent: string | null): Doing | null {
    const found = renaming(words);
    const to = s.sure ? titled(words, s.to) : (found?.to ?? null);
    if (to === null) return null;
    const subject = found?.subject ?? null;
    const isIt =
      subject === null || /^(?:it|this|that|this one|that one|(?:this|that) task)$/iu.test(subject);
    const name = s.sure
      ? s.task
      : isIt
        ? (s.task ?? recent)
        : (namedTask(subject, tasks.map(known)) ?? s.task);
    const task = tasks.find((x) => x.name === name);
    if (
      task !== undefined &&
      (s.sure || !sameTitle(task.title, to) || namesIt([task], subject ?? '', task.name))
    )
      return { wish: { do: 'rename', task: task.id, to } };
    const others = tasks.filter((x) => !sameTitle(x.title, to));
    return reply(
      whichTask(others, `Which one should be called ${short(to, 40)}?`, (x) => ({
        do: 'rename',
        task: x.id,
        to,
      })),
    );
  }

  /** The rules that some words can mean, wherever they live: a task, this bot, or all bots. */
  #rulesLike(r: Reader, w: Where, words: string, task?: string): Found[] {
    const { tasks, rules } = this.around(r, w);
    const about = withoutTitles(words, tasks);
    const inTasks = tasks
      .filter((x) => task === undefined || x.name === task)
      .flatMap((x) =>
        rulesMeant(x, about).map((rule): Found => ({
          ...{ task: x, words: rule.words },
          rule: ruleIds(x.rules)[x.rules.indexOf(rule)] ?? '',
        })),
      );
    if (task !== undefined) return inTasks;
    const own = rules
      .filter((x) => shared(about, x.words) >= 0.5)
      .map((line): Found => ({ line, rule: line.line, words: line.words }));
    return [...inTasks, ...own];
  }
  #drop(t: Tx, w: Where, f: Found): Reply {
    if (f.line !== undefined) return this.#dropLine(t, w, f.line);
    const task = f.task as TaskJson;
    const rule = ruleAs(task, f.rule);
    const to = withoutRules(task, rule === undefined ? [] : [rule]);
    const info = this.#write(t, w, to.task, 'edit');
    return {
      ...{ text: `Done. ${to.line}`, home: 'task_rule' as const, task: task.id },
      receipt: receiptOf('changed', info, to.task),
    };
  }
  #dropLine(t: Tx, w: Where, line: RuleLine): Reply {
    const info = this.#commit(t, w, 'edit', [withoutRuleLine(this.#p.home().view(t), w.bot, line)]);
    return {
      text: `Done. ${holdsNoMore(line)}`,
      home: line.home,
      receipt: { type: 'receipt', change: 'rule', version: info.changeId, lines: [] },
    };
  }

  // By a tap or by saying it.

  rename(t: Tx, w: Who & Pick<Where, 'space'>, task: TaskJson, to: string): Reply {
    const now = renamed(task, to);
    if (same(task, now)) return { text: `It is **${task.title}** already.`, home: 'task', task: task.id };
    const info = this.#write(t, w, now, 'edit');
    return {
      ...{ text: `Done. It is **${now.title}** now.`, home: 'task' as const, task: task.id },
      receipt: receiptOf('changed', info, now),
    };
  }
  /** The whole folder goes in one commit, and one tap brings it back. */
  remove(t: Tx, w: Who, id: string): Reply {
    const view = available(t, this.#p.home());
    const task = taskOf(view, w.bot, id);
    if (task === null) throw new XinuError('not_found', 'there is no such task');
    const files = filesBack(this.#p.home().view(t), null, taskFolder(view, w.bot, task.name));
    const info = this.#commit(t, w, 'remove', files);
    return {
      ...{ text: `Done. I have forgotten **${task.title}**.`, home: 'task' as const, task: id },
      receipt: receiptOf('removed', info, task),
    };
  }
  /** One change taken back: the last one, or the one that is named (rule 14). */
  undo(t: Tx, w: Who, id: string, version?: string): Reply {
    const where = this.#folderAt(t, w.bot, id, version);
    const back = takeBack(this.#p.home(), t, w.bot, { ...where, id }, version);
    const info = this.#commit(t, w, 'revert', back.files, { reverts: back.change.changeId });
    if (back.gone?.madeBy === 'bot')
      notAgain(t, w.bot, back.gone, { id: this.#p.newId('tmb'), at: this.#p.clock.now() });
    const task = back.task ?? back.gone;
    const title = task?.title ?? 'That';
    const text =
      back.task === null ? `Done. I have forgotten **${title}**.` : `Done. **${title}** is as it was before.`;
    return {
      ...{ text, home: 'task' as const, task: id },
      receipt: {
        ...{ type: 'receipt', change: 'undone', version: info.changeId, task: id },
        ...(task === null ? {} : { title: task.title }),
        lines: [],
      },
    };
  }
  /** A rule for all bots takes the place of what single bots had of their own when it was said. What came later stays. */
  applyToAll(t: Tx, w: Who, version: string): { text: string; receipt: Receipt & { version: string } } {
    const home = this.#p.home();
    const { before, after } = home.sides(t, version);
    const view = home.view(t);
    const said = forAllIn(before, after);
    if (said.length === 0) throw new XinuError('not_found', 'this change is of something else');
    const words = said.filter((x) => rulesOf(view, w.bot, '').some((r) => r.words === x));
    if (words.length === 0) throw new XinuError('conflict', 'This rule holds no more.');
    const bots = this.#p.bots(t);
    const keepers = words
      .flatMap((x) => {
        const then = keepersOf(after, bots, x).flatMap((k) => k.lines.map((line) => `${k.slug} ${line}`));
        return keepersOf(view, bots, x).map((k) => ({
          ...k,
          lines: k.lines.filter((line) => then.includes(`${k.slug} ${line}`)),
        }));
      })
      .filter((k) => k.lines.length > 0);
    if (keepers.length === 0) throw new XinuError('conflict', 'All your bots go by this rule already.');
    const info = this.#commit(t, w, 'edit', withoutKept(view, keepers));
    return {
      text: `Done. ${sayApplied(keepers, w.bot)}`,
      receipt: { type: 'receipt', change: 'rule', version: info.changeId, lines: [] },
    };
  }
  /** One change of the rules taken back. What was taught after it stays, also where it stands in the next line. */
  undoRule(t: Tx, w: Who, version: string): Reply {
    const home = this.#p.home();
    const { change, files } = this.#backOf(t, version);
    if (change.paths.some((p) => p !== STANDING && !/^bots\/[^/]+\/corrections\.md$/u.test(p)))
      throw new XinuError('not_found', 'this change is of something else');
    const space = w.space;
    const info = this.#commit(t, w, 'revert', files, { reverts: change.changeId });
    // What is said is read from what was done: a rule that a newer one has ended does not come back.
    const others = othersIn(info.paths, w.bot, this.#p.bots(t));
    const { came, went } =
      space === undefined
        ? { came: [], went: [] }
        : rulesBeside(home, t, { bot: w.bot, space }, info.changeId);
    const lines = [
      ...went.map((l) => `This holds no more: ${sayRule(l)}.`),
      ...came.map((l) => `This holds again: ${sayRule(l)}.`),
      ...(others.length === 0 ? [] : [sayOwnAgain(others)]),
    ];
    return {
      text: `Done. ${lines.length === 0 ? 'Your rules are as they were before.' : lines.join(' ')}`,
      home: change.paths.includes(STANDING) ? 'all_bots_rule' : 'bot_rule',
      receipt: { type: 'receipt', change: 'undone', version: info.changeId, lines: [] },
    };
  }
  #backOf(t: Tx, version: string): Pick<ReturnType<HomeRepo['inverse']>, 'change' | 'files'> {
    const home = this.#p.home();
    const view = home.view(t);
    const sides = home.sides(t, version);
    try {
      const whole = home.inverse(t, version);
      if (!bringsBackEnded(view, sides, whole.files)) return whole;
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'conflict') throw e;
    }
    const files = rulesBack(view, sides);
    if (files.length === 0)
      throw new XinuError('conflict', 'This is taken back already, or a newer rule holds in its place.');
    return { change: sides.change, files };
  }
  /** The task as it was after an earlier change, with everything in its folder. */
  bringBack(t: Tx, w: Who, id: string, version: string): CommitInfo {
    const home = this.#p.home();
    const { name, folder } = this.#folderAt(t, w.bot, id, version);
    const { change, after } = home.sides(t, version);
    if (taskAt(available(t, home, after), w.bot, name)?.id !== id)
      throw new XinuError('not_found', 'there is no such version of this task');
    requireOwnFolder(available(t, home), w.bot, name, id, folder);
    const files = filesBack(home.view(t), after, folder, taskFolder(after, w.bot, name));
    if (files.length === 0) throw new XinuError('conflict', 'it is so already');
    return this.#commit(t, w, 'revert', files, { reverts: change.changeId });
  }
  /** One line of the note goes: a place, a step, a rule or something that is asked for. */
  removeLine(t: Tx, w: Who, of: string, line: string): CommitInfo {
    const view = available(t, this.#p.home());
    const task = taskOf(view, w.bot, of);
    if (task === null) throw new XinuError('not_found', 'there is no such task');
    const [part, id = ''] = line.split(':');
    const ids = stepIds(task.steps);
    const lists = {
      where: () => ({
        sources: task.sources.filter((s) => s.id !== id),
        steps: numbered(task.steps.filter((s) => s.source !== id)),
      }),
      step: () => ({ steps: numbered(task.steps.filter((_, i) => ids[i] !== id)) }),
      rule: () => ({ rules: task.rules.filter((r) => r !== ruleAs(task, id)) }),
      asks: () => ({ inputs: task.inputs.filter((i) => i.name !== id) }),
    };
    const make = Object.hasOwn(lists, part ?? '') ? lists[part as keyof typeof lists] : null;
    const next = { ...task, ...make?.() };
    if (same(task, next)) throw new XinuError('not_found', 'there is no such line');
    return this.#write(t, { ...w, space: spaceOf(view, w.bot, task.name) ?? '' }, next, 'edit');
  }

  /** The folder of a task by its id, also of one that is gone: a version of it says how it was called. */
  #folderAt(r: Reader, bot: string, id: string, version?: string): { name: string; folder: string } {
    const home = this.#p.home();
    const at = (view: HomeView | null) => {
      const task = taskOf(available(r, home, view), bot, id);
      return task === null ? null : { name: task.name, folder: taskFolder(view, bot, task.name) };
    };
    const now = at(home.view(r));
    if (now !== null) return now;
    const versions =
      version === undefined
        ? [rootOf(bot), 'skills/'].flatMap((root) => changesOf(r, root, GONE_AMONG).map((c) => c.changeId))
        : [version];
    for (const v of versions) {
      const { before, after } = home.sides(r, v);
      const was = at(after) ?? at(before);
      if (was !== null) return was;
    }
    throw new XinuError('not_found', 'there is no such task');
  }

  /** What was said about one thing that cannot be done, such as a change that is taken back already. */
  #said(t: Tx, fn: () => Reply, what: string): Reply {
    try {
      return t.savepoint(fn);
    } catch (e) {
      if (!(e instanceof XinuError) || (e.code !== 'conflict' && e.code !== 'not_found')) throw e;
      if (takenTitle(e) !== null) throw e;
      return {
        text:
          e.code === 'conflict'
            ? `**${what}** was changed again since, so I left it as it is. Tell me what should go.`
            : `There is nothing to take back in **${what}**.`,
        home: 'task',
      };
    }
  }

  #write(t: Tx, w: Who & Pick<Where, 'space'>, task: TaskJson, verb: 'create' | 'edit'): CommitInfo {
    if (verb === 'create') return this.#commit(t, w, verb, filesOf(w.bot, task, w.space));
    const view = available(t, this.#p.home());
    if (taskAt(view, w.bot, task.name)?.id !== task.id)
      throw new XinuError('not_found', 'there is no such task');
    return this.#commit(t, w, verb, editedFiles(view, w.bot, task, w.space));
  }
  #commit(
    t: Tx,
    w: Who,
    verb: 'create' | 'edit' | 'remove' | 'revert',
    files: HomeFile[],
    { reverts, by }: { reverts?: string; by?: Actor } = {},
  ): CommitInfo {
    const view = this.#p.home().view(t);
    checkTitles(available(t, this.#p.home(), view), w.bot, files);
    for (const { path, text } of files)
      if (text !== null && path.endsWith('/corrections.md')) requireRoom(path, text, view?.read(path) ?? '');
    const info = this.#p.home().commitIn(t, {
      ...{ verb, files, actor: by ?? { kind: 'owner', deviceId: w.deviceId } },
      origin: by === undefined ? 'owner' : 'agent',
      ...(reverts === undefined ? {} : { reverts }),
    });
    // Runs that work on it go on by it as it is now (rule 37).
    for (const { path, text } of files)
      if (text !== null && path.endsWith('/task.json')) {
        const task = (JSON.parse(text) as TaskJson).id;
        const bots = path.startsWith('skills/') ? this.#p.bots(t).map((b) => b.slug) : [w.bot];
        for (const bot of bots) revise(t, { bot, task, version: info.changeId });
      }
    return info;
  }
}

/** A task that is gone is looked for among so many changes when nobody says which one took it away. */
const GONE_AMONG = 50;
/** What a tap on a rule that is no more is answered. */
const goneRule = (of: string | undefined, task: TaskJson | undefined): Reply =>
  of === undefined
    ? { text: 'This rule has changed since. Look at your rules.', home: 'bot_rule' }
    : task === undefined
      ? { text: 'This task is gone already, and its rules with it.', home: 'task' }
      : {
          ...{ text: `This rule has changed since. Look at **${task.title}**.`, home: 'task_rule' },
          task: task.id,
        };
const DAY_MS = 86_400_000;
/** Whether the bot has made a task by itself since then, also one that was taken back. */
const hasPickedUp = (r: Reader, bot: string, since: number): boolean =>
  r
    .prepare(
      `SELECT 1 FROM home_changes c JOIN home_paths p ON p.n = c.n
       WHERE c.actor = ? AND c.verb = 'create' AND c.created_at > ? AND p.path GLOB 'bots/*/skills/*/task.json' LIMIT 1`,
    )
    .get([`bot:${bot}`, since]) !== undefined;
const iDoThat = (task: TaskJson): Reply => ({
  ...{ text: `I do that already, as **${task.title}**.`, home: 'task', task: task.id },
});
const WHICH_WORK = 'Which one do you mean? Say in a few words what I should do, and when.';
/** "Done. **Award fares** is as it was before. What you had in the vault before holds again." */
function inOne(replies: readonly Reply[]): Reply | null {
  const [first, ...others] = replies;
  if (first === undefined) return null;
  const receipts = replies.flatMap((x) => (x.receipt === undefined ? [] : [x.receipt]));
  const [receipt, ...more] = receipts;
  return {
    ...replies.find((x) => x.task !== undefined),
    ...{
      home: first.home,
      text: [first.text, ...others.map((x) => x.text.replace(/^Done\. /u, ''))].join(' '),
    },
    ...(receipt === undefined ? {} : { receipt }),
    ...(more.length === 0 ? {} : { more }),
  };
}
const holdsNoMore = (l: RuleLine): string => `This holds no more: ${sayRule(l)}.`;
const placeOf = ({ messageId, start, end }: Span): Span => ({ messageId, start, end });
/** No two tasks of one space have one title, however the second came to it: by a name, an undo or a version of before. */
function checkTitles(view: HomeView | null, bot: string, files: readonly HomeFile[]): void {
  for (const { path, text } of files) {
    const name = /\/skills\/([^/]+)\/task\.json$/u.exec('/' + path)?.[1];
    if (name === undefined || text === null) continue;
    const { title } = JSON.parse(text) as TaskJson;
    if (taskAt(view, bot, name)?.title === title) continue;
    const front = files.find((f) => f.path === path.replace(/task\.json$/u, 'SKILL.md'))?.text;
    const space = front === undefined || front === null ? spaceOf(view, bot, name) : spaceIn(front);
    const other = tasksOf(view, bot, space ?? undefined).find(
      (t) => t.name !== name && sameTitle(t.title, title),
    );
    if (other !== undefined) throw titleTaken(other.title);
  }
}
/** Whether this message brought a new value for an item that was there. */
const isNewValue = (r: Reader, messageId: string, item: string): boolean => {
  const how = r
    .prepare(
      `SELECT k.how FROM vault_takes k JOIN vault_versions v ON v.item_id = k.item_id AND v.version = k.version
       WHERE k.source = ? AND k.item_id = ? AND v.offered IS NOT 1`,
    )
    .get([messageId, item])?.['how'];
  return how === 'version' || how === 'pending';
};

/** A task as the reader of sentences knows it. */
export const known = (t: TaskJson) => ({ name: t.name, title: t.title, places: placesOf(t) });
const nameOf = (s: TaskJson['sources'][number]): string =>
  /\p{Lu}[\p{L}\p{N}&]*(?: \p{Lu}[\p{L}\p{N}&]*)*/u.exec(s.label)?.[0] ?? voiced(s.label);
