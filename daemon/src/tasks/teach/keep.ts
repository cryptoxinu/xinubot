import type { CommitInfo, HomeFile, HomeRepo } from '../../bots/home-repo.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { idMaker } from '../../ids.ts';
import type { Clock } from '../../ports.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { type ReadStatement, tasksAt } from '../route/read.ts';
import type { Home, Span, TaskJson } from '../schema/types.ts';
import { changeOf, renamed, ruled, rulesMeant, takesBack, withoutRules } from './change.ts';
import { draftOf } from './draft.ts';
import { wordsAt } from './evidence.ts';
import { filesOf, folderOf, spaceOf, taskAt, takenNames, tasksOf } from './files.ts';
import { filesBack, takeBack } from './history.ts';
import { giveItem, placesOf, saysMore, takersOf } from './items.ts';
import { joined } from './join.ts';
import { type Receipt, lastOf } from './last.ts';
import { type Places, type Proposal, madeOf } from './proposal.ts';
import { learntLine, listed } from './receipt.ts';
import { type RuleLine, STANDING, rulesOf, withRuleLine, withoutRuleLine } from './rules.ts';
import type { KeptItem, Said } from './said.ts';
import { confirmed, confirmedForAll, forAll, voiced } from './voice.ts';
import { isSameTask, shared } from './words.ts';
import { notAgain } from './again.ts';
import {
  type Found,
  isTainted,
  namesIt,
  nothingSaidOf,
  numbered,
  receiptOf,
  same,
  tasksLike,
  titled,
  withoutTitles,
} from './keep-parts.ts';

/** Who is taught, and where it was said. */
export interface Where {
  bot: string;
  space: string;
  threadId: string;
  runId: string;
  deviceId: string;
}
export interface Placed extends ReadStatement {
  messageId: string;
  /** Items of the vault that a task gets a reference to, and the tasks that can be meant. */
  gives?: { items: KeptItem[]; tasks: string[] };
}
/** What a button of a question does. It holds ids and places, and of a name the new one. */
export type Wish =
  | { do: 'nothing' }
  | { do: 'say'; messageId: string; start: number; end: number; task: string }
  | { do: 'give'; messageId: string; start: number; end: number; task: string; source?: string }
  | { do: 'drop_task'; task: string }
  | { do: 'drop_rule'; task?: string; rule: string }
  | { do: 'rename'; task: string; to: string };
/** What the bot says, what stands under it, and what it asks. */
export interface Reply {
  text: string;
  receipt?: Receipt;
  ask?: { prompt: string; options: Record<string, Wish> };
  home: Home;
  task?: string;
}
/** It runs in the transaction in which it was made or in a later one, and works from what is there then. */
export type Plan = (t: Tx) => Reply;
export interface KeepParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  home: () => HomeRepo;
  places: (r: Reader, bot: string, space: string) => Places;
}

const NOTHING: Wish = { do: 'nothing' };
const LEAVE = 'Leave it as it is';
const short = (s: string, max = 60): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).replace(/\s+\S*$/u, '')}…`;
};
const bare = (s: string): string => s.replace(/[.!]+$/u, '');

/** Writes what the owner taught, each time as one commit of theirs, in the transaction of whoever answers them. */
export class Keep {
  readonly #p: KeepParts;
  constructor(p: KeepParts) {
    this.#p = p;
  }

  /** The tasks and rules that a statement can touch, and what "that" means in this thread. */
  around(r: Reader, w: Pick<Where, 'bot' | 'space' | 'threadId'>) {
    const view = this.#p.home().view(r);
    const tasks = tasksOf(view, w.bot, w.space);
    const last = lastOf(r, w.threadId, w.bot);
    const recent = tasks.some((t) => t.name === last.task) ? last.task : null;
    return { view, tasks, last: { ...last, task: recent }, rules: rulesOf(view, w.bot, w.space) };
  }

  /** The task that teaching the same once more would change (rule 12 of the lane). */
  sameAs(tasks: readonly TaskJson[], made: TaskJson): TaskJson | null {
    const of = (t: TaskJson) => ({ when: t.when, title: t.title, places: t.sources.map((s) => s.label) });
    return (
      tasks.find((t) => t.title.toLowerCase() === made.title.toLowerCase()) ??
      tasks.find((t) => isSameTask(of(t), of(made))) ??
      null
    );
  }

  /**
   * What one statement does, for the transaction that answers it. Null: code cannot tell what it means, and the model
   * that answers is asked. `proposal`: what the writer made of it, for a task. `isMeant`: that model has said that it is
   * about what was taught.
   */
  plan(
    r: Reader,
    w: Where,
    said: readonly Said[],
    s: Placed,
    proposal: Proposal | null,
    isMeant = false,
  ): Plan | null {
    const at: Span = { messageId: s.messageId, start: s.start, end: s.end };
    if (s.act !== undefined) return this.#act(r, w, said, s, at, isMeant);
    const { home, task } = s;
    if (s.gives !== undefined) return this.#give(r, w, said, at, s.gives);
    if (home === 'task') return (t) => this.#learn(t, w, said, at, proposal, task);
    if (home === 'task_rule' && task === undefined) {
      const { tasks } = this.around(r, w);
      const like = tasks.filter((x) => tasksAt(wordsAt(said, at), [known(x)]).length > 0);
      const wish = (x: TaskJson): Wish => ({ do: 'say', ...at, task: x.name });
      return whichTask(like.length > 0 || !isMeant ? like : tasks, 'Which one is that for?', wish);
    }
    if (home === 'task_rule' && task !== undefined) return this.#change(r, w, said, at, task, false);
    if (home === 'bot_rule' || home === 'all_bots_rule') return (t) => this.#rule(t, w, said, at, home);
    return null;
  }

  // Teaching.

  #learn(t: Tx, w: Where, said: readonly Said[], at: Span, proposal: Proposal | null, known?: string): Reply {
    const { view, tasks } = this.around(t, w);
    const own = said.filter((s) => s.messageId === at.messageId);
    const places = this.#p.places(t, w.bot, w.space);
    const now = this.#p.clock.now();
    const o = { places, at: now, taken: takenNames(view, w.bot), madeBy: 'owner' as const, whole: [at] };
    const { task, notSure } = madeOf(proposal ?? draftOf(own, [at]), own, o);
    const old =
      (known === undefined ? undefined : tasks.find((x) => x.name === known)) ?? this.sameAs(tasks, task);
    if (old != null) {
      const more = joined(old, task);
      if (same(old, more))
        return { text: `I do that already, as **${old.title}**.`, home: 'task', task: old.name };
      const info = this.#write(t, w, more, 'edit');
      return {
        ...{ text: `Done. ${learntLine(more).replace(/^Learnt as /u, 'I changed ')}`, home: 'task' as const },
        ...{ task: old.name, receipt: receiptOf('changed', info, more, notSure) },
      };
    }
    const info = this.#write(t, w, task, 'create');
    return {
      ...{ text: learntLine(task), home: 'task' as const, task: task.name },
      receipt: receiptOf('learnt', info, task, notSure),
    };
  }

  #change(r: Reader, w: Where, said: readonly Said[], at: Span, name: string, allowed: boolean): Plan | null {
    const task = this.around(r, w).tasks.find((x) => x.name === name);
    if (task === undefined) return null;
    const words = wordsAt(said, at);
    const about = { home: 'task_rule' as const, task: name };
    let to;
    try {
      to = changeOf(task, said, at, this.#p.places(r, w.bot, w.space));
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'invalid_argument') throw e;
      return () => ({ ...about, text: `I could not add that to **${task.title}**: ${e.message}.` });
    }
    if (to === null) return whichRule(this.#rulesLike(r, w, words, name), 'task_rule');
    if (to.loosens.length > 0 && !allowed && isTainted(r, w.threadId)) {
      const old = to.loosens.map((x) => `"${bare(voiced(x.words))}"`).join(', ');
      const prompt = `Replace? ${old} in ${task.title} would hold no more.`;
      const options = { Replace: { do: 'say' as const, ...at, task: name }, [LEAVE]: NOTHING };
      return () => ({ ...about, text: '', ask: { prompt, options } });
    }
    if (same(task, to.task)) return () => ({ ...about, text: `That is so already in **${task.title}**.` });
    const { line, task: now } = to;
    return (t) => ({
      ...{ ...about, text: `Done. ${line}` },
      receipt: receiptOf('changed', this.#write(t, w, now, 'edit'), now),
    });
  }

  /** The tasks that a statement gives what it put into the vault. */
  takers(r: Reader, w: Pick<Where, 'bot' | 'space' | 'threadId'>, words: string, s: ReadStatement): string[] {
    const { tasks, last } = this.around(r, w);
    return takersOf(words, s, tasks, last.task).map((x) => x.name);
  }
  #give(
    r: Reader,
    w: Where,
    said: readonly Said[],
    at: Span,
    gives: { items: KeptItem[]; tasks: string[] },
    source?: string,
  ): Plan | null {
    const tasks = this.around(r, w).tasks.filter((x) => gives.tasks.includes(x.name));
    const [task, ...more] = tasks;
    if (task === undefined) return null;
    if (more.length > 0)
      return whichTask(tasks, 'Which one is that for?', (x) => ({ do: 'give', ...at, task: x.name }));
    const words = wordsAt(said, at);
    const sources = task.sources.map((x) => ({ ...x }));
    const placed = gives.items.filter((i) => {
      const chosen = sources.filter((x) => x.id === source);
      return giveItem(said, at.messageId, i, chosen.length > 0 ? chosen : sources);
    });
    if (placed.length < gives.items.length && sources.length > 0) {
      const options = sources.map((x): [string, Wish] => [
        short(voiced(x.label)),
        { do: 'give', ...at, task: task.name, source: x.id },
      ]);
      return asks('task_rule', `Where in ${task.title} do I use it?`, options);
    }
    const hasMore = saysMore(words, task, gives.items) || placed.length < gives.items.length;
    const next = { ...task, sources };
    const now = hasMore ? ruled(next, said, at) : next;
    const about = { home: 'task_rule' as const, task: task.name };
    if (same(task, now)) return () => ({ ...about, text: `That is so already in **${task.title}**.` });
    const places = sources.filter((x) => gives.items.some((i) => x.items?.includes(i.item)));
    const what = listed(gives.items.map((i) => `your ${lowerOf(i.title)}`));
    const where = places.length === 0 ? '' : ` at ${listed(places.map((x) => nameOf(x)))}`;
    return (t) => ({
      ...{ ...about, text: `Done. I use ${what}${where} from now on.` },
      receipt: receiptOf('changed', this.#write(t, w, now, 'edit'), now),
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
    const file = withRuleLine(this.#p.home().view(t), w.bot, home, line);
    try {
      const info = this.#commit(t, w, 'edit', [file]);
      return {
        text: `Done. ${home === 'all_bots_rule' ? confirmedForAll(words) : confirmed(words)}`,
        home,
        receipt: { type: 'receipt', change: 'rule', version: info.changeId, lines: [] },
      };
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

  #act(r: Reader, w: Where, said: readonly Said[], s: Placed, at: Span, isMeant: boolean): Plan | null {
    const { tasks, last } = this.around(r, w);
    const { receipt } = last;
    const words = wordsAt(said, at);
    const task = tasks.find((x) => x.name === s.task);
    if (s.act === 'undo') {
      if (task !== undefined && task.name !== receipt?.task)
        return (t) => this.#said(t, () => this.undo(t, w, task.name), task.title);
      // "Undo that" after another answer is of that answer, unless the words say what else.
      const isSaid = task !== undefined && namesIt([task], words, task.name);
      if (receipt === null || !(last.isFresh || isMeant || isSaid || nothingSaidOf(words))) return null;
      const { task: of, version, title = 'That' } = receipt;
      return of === undefined
        ? (t) => this.#said(t, () => this.undoRule(t, w, version), 'That rule')
        : (t) => this.#said(t, () => this.undo(t, w, of, version), title);
    }
    if (s.act === 'rename') {
      const to = titled(words, s.to);
      if (to === null) return null;
      if (task !== undefined) return (t) => this.rename(t, w, task, to);
      const wish = (x: TaskJson): Wish => ({ do: 'rename', task: x.name, to });
      return whichTask(tasks, 'Which one should have another name?', wish);
    }
    if (s.home === 'task') {
      const like = task === undefined ? tasksLike(tasks, words) : [task];
      const [only] = like;
      if (only !== undefined && like.length === 1) return (t) => this.remove(t, w, only.name);
      return whichTask(like, 'Which one should I forget?', (x) => ({ do: 'drop_task', task: x.name }));
    }
    // "Forget that rule": the one that was said last.
    if (nothingSaidOf(words) && receipt?.change === 'rule')
      return (t) => this.#said(t, () => this.undoRule(t, w, receipt.version), 'That rule');
    const named = task !== undefined && namesIt([task], words, task.name) ? task.name : undefined;
    const like = this.#rulesLike(r, w, words, named);
    const [only] = like;
    if (only !== undefined && like.length === 1 && !isTainted(r, w.threadId))
      return (t) => this.#drop(t, w, only);
    return whichRule(like, s.home);
  }

  /** The rules that some words can mean, wherever they live: a task, this bot, or all bots. */
  #rulesLike(r: Reader, w: Where, words: string, task?: string): Found[] {
    const { tasks, rules } = this.around(r, w);
    const about = withoutTitles(words, tasks);
    const inTasks = tasks
      .filter((x) => task === undefined || x.name === task)
      .flatMap((x) =>
        rulesMeant(x, about).map((rule): Found => ({ task: x, rule: rule.id, words: rule.words })),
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
    const to = withoutRules(
      task,
      task.rules.filter((r) => r.id === f.rule),
    );
    const info = this.#write(t, w, to.task, 'edit');
    return {
      ...{ text: `Done. ${to.line}`, home: 'task_rule' as const, task: task.name },
      receipt: receiptOf('changed', info, to.task),
    };
  }
  #dropLine(t: Tx, w: Where, line: RuleLine): Reply {
    const info = this.#commit(t, w, 'edit', [withoutRuleLine(this.#p.home().view(t), w.bot, line)]);
    return {
      text: `Done. This holds no more: "${bare(voiced(line.home === 'all_bots_rule' ? forAll(line.words) : line.words))}".`,
      home: line.home,
      receipt: { type: 'receipt', change: 'rule', version: info.changeId, lines: [] },
    };
  }

  /** What the owner chose on a card. Null: nothing is to be done, or it is gone meanwhile. */
  chosen(t: Tx, w: Where, wish: Wish, said: (messageId: string) => Said[]): Reply | null {
    const { tasks, rules } = this.around(t, w);
    const task = 'task' in wish ? tasks.find((x) => x.name === wish.task) : undefined;
    switch (wish.do) {
      case 'nothing':
        return null;
      case 'say': {
        const { messageId, start, end } = wish;
        return this.#change(t, w, said(messageId), { messageId, start, end }, wish.task, true)?.(t) ?? null;
      }
      case 'give': {
        const { messageId, start, end, source } = wish;
        const own = said(messageId);
        const items = own.flatMap((s) => s.items.filter((i) => i.start >= start && i.end <= end));
        const at = { messageId, start, end };
        return this.#give(t, w, own, at, { items, tasks: [wish.task] }, source)?.(t) ?? null;
      }
      case 'drop_task':
        return task === undefined ? null : this.remove(t, w, task.name);
      case 'rename':
        return task === undefined ? null : this.rename(t, w, task, wish.to);
      case 'drop_rule': {
        if (wish.task !== undefined) {
          const rule = task?.rules.find((r) => r.id === wish.rule);
          return task === undefined || rule === undefined
            ? null
            : this.#drop(t, w, { task, rule: rule.id, words: rule.words });
        }
        const line = rules.find((r) => r.line === wish.rule);
        return line === undefined ? null : this.#dropLine(t, w, line);
      }
    }
  }

  // By a tap or by saying it.

  rename(t: Tx, w: Pick<Where, 'bot' | 'space' | 'deviceId'>, task: TaskJson, to: string): Reply {
    const now = renamed(task, to);
    if (same(task, now)) return { text: `It is **${task.title}** already.`, home: 'task', task: task.name };
    const info = this.#write(t, w, now, 'edit');
    return {
      ...{ text: `Done. It is **${now.title}** now.`, home: 'task' as const, task: task.name },
      receipt: receiptOf('changed', info, now),
    };
  }
  /** The whole folder goes in one commit, and one tap brings it back. */
  remove(t: Tx, w: Pick<Where, 'bot' | 'deviceId'>, name: string): Reply {
    const view = this.#p.home().view(t);
    const task = taskAt(view, w.bot, name);
    if (task === null) throw new XinuError('not_found', 'there is no such task');
    const files = filesBack(view, null, folderOf(w.bot, name));
    const info = this.#commit(t, w, 'remove', files);
    return {
      ...{ text: `Done. I have forgotten **${task.title}**.`, home: 'task' as const, task: name },
      receipt: receiptOf('removed', info, task),
    };
  }
  /** One change taken back: the last one, or the one that is named (rule 14). */
  undo(t: Tx, w: Pick<Where, 'bot' | 'deviceId'>, name: string, version?: string): Reply {
    const back = takeBack(this.#p.home(), t, w.bot, name, version);
    const info = this.#commit(t, w, 'revert', back.files, back.change.changeId);
    if (back.gone?.madeBy === 'bot')
      notAgain(t, w.bot, back.gone, { id: this.#p.newId('tmb'), at: this.#p.clock.now() });
    const task = back.task ?? back.gone;
    const title = task?.title ?? name;
    const text =
      back.task === null ? `Done. I have forgotten **${title}**.` : `Done. **${title}** is as it was before.`;
    return {
      ...{ text, home: 'task' as const, task: name },
      receipt: {
        ...{ type: 'receipt', change: 'undone', version: info.changeId, task: name },
        ...(task === null ? {} : { title: task.title }),
        lines: [],
      },
    };
  }
  undoRule(t: Tx, w: Pick<Where, 'bot' | 'deviceId'>, version: string): Reply {
    const { change, files } = this.#p.home().inverse(t, version);
    if (change.paths.some((p) => p !== STANDING && p !== `bots/${w.bot}/corrections.md`))
      throw new XinuError('not_found', 'this change is of something else');
    const info = this.#commit(t, w, 'revert', files, change.changeId);
    return {
      ...{ text: 'Done. Your rules are as they were before.' },
      home: change.paths.includes(STANDING) ? 'all_bots_rule' : 'bot_rule',
      receipt: { type: 'receipt', change: 'undone', version: info.changeId, lines: [] },
    };
  }
  /** The task as it was after an earlier change, with everything in its folder. */
  bringBack(t: Tx, w: Pick<Where, 'bot' | 'deviceId'>, name: string, version: string): CommitInfo {
    const home = this.#p.home();
    const { change, after } = home.sides(t, version);
    if (taskAt(after, w.bot, name) === null)
      throw new XinuError('not_found', 'there is no such version of this task');
    const files = filesBack(home.view(t), after, folderOf(w.bot, name));
    if (files.length === 0) throw new XinuError('conflict', 'it is so already');
    return this.#commit(t, w, 'revert', files, change.changeId);
  }
  /** One line of the note goes: a place, a step, a rule or something that is asked for. */
  removeLine(t: Tx, w: Pick<Where, 'bot' | 'deviceId'>, name: string, line: string): CommitInfo {
    const view = this.#p.home().view(t);
    const task = taskAt(view, w.bot, name);
    if (task === null) throw new XinuError('not_found', 'there is no such task');
    const [part, id = ''] = line.split(':');
    const lists = {
      where: () => ({
        sources: task.sources.filter((s) => s.id !== id),
        steps: numbered(task.steps.filter((s) => s.source !== id)),
      }),
      step: () => ({ steps: numbered(task.steps.filter((s) => String(s.n) !== id)) }),
      rule: () => ({ rules: task.rules.filter((r) => r.id !== id) }),
      asks: () => ({ inputs: task.inputs.filter((i) => i.name !== id) }),
    };
    const make = Object.hasOwn(lists, part ?? '') ? lists[part as keyof typeof lists] : null;
    const next = { ...task, ...make?.() };
    if (same(task, next)) throw new XinuError('not_found', 'there is no such line');
    return this.#write(t, { ...w, space: spaceOf(view, w.bot, name) ?? '' }, next, 'edit');
  }

  /** What was said about one thing that cannot be done, such as a change that is taken back already. */
  #said(t: Tx, fn: () => Reply, what: string): Reply {
    try {
      return t.savepoint(fn);
    } catch (e) {
      if (!(e instanceof XinuError) || (e.code !== 'conflict' && e.code !== 'not_found')) throw e;
      return {
        text:
          e.code === 'conflict'
            ? `**${what}** was changed again since, so I left it as it is. Tell me what should go.`
            : `There is nothing to take back in **${what}**.`,
        home: 'task',
      };
    }
  }

  #write(
    t: Tx,
    w: Pick<Where, 'bot' | 'space' | 'deviceId'>,
    task: TaskJson,
    verb: 'create' | 'edit',
  ): CommitInfo {
    return this.#commit(t, w, verb, filesOf(w.bot, task, w.space));
  }
  #commit(
    t: Tx,
    w: Pick<Where, 'deviceId'>,
    verb: 'create' | 'edit' | 'remove' | 'revert',
    files: HomeFile[],
    reverts?: string,
  ): CommitInfo {
    return this.#p.home().commitIn(t, {
      ...{ verb, files, actor: { kind: 'owner', deviceId: w.deviceId }, origin: 'owner' },
      ...(reverts === undefined ? {} : { reverts }),
    });
  }
}

/** A task as the reader of sentences knows it. */
export const known = (t: TaskJson) => ({ name: t.name, title: t.title, places: placesOf(t) });
const lowerOf = (title: string): string =>
  /^\p{Lu}\p{Ll}+(?: \p{Ll}+)*$/u.test(title) ? title.charAt(0).toLowerCase() + title.slice(1) : title;
const nameOf = (s: TaskJson['sources'][number]): string =>
  /\p{Lu}[\p{L}\p{N}&]*(?: \p{Lu}[\p{L}\p{N}&]*)*/u.exec(s.label)?.[0] ?? voiced(s.label);

/** One wish for each thing that could be meant, and one button that does nothing. */
const asks = (home: Home, prompt: string, options: [string, Wish][]): Plan | null =>
  options.length === 0
    ? null
    : () => ({
        text: '',
        home,
        ask: { prompt, options: { ...Object.fromEntries(options), [LEAVE]: NOTHING } },
      });
const MOST = 5;
const whichRule = (like: readonly Found[], home: Home): Plan | null =>
  asks(
    home,
    like.length === 1 ? 'Take this rule out?' : 'Which rule do you mean?',
    like
      .slice(0, MOST)
      .map((f) => [
        `${bare(short(voiced(f.line?.home === 'all_bots_rule' ? forAll(f.words) : f.words)))} (${f.task?.title ?? (f.line?.home === 'all_bots_rule' ? 'all bots' : 'this bot')})`,
        { do: 'drop_rule', rule: f.rule, ...(f.task === undefined ? {} : { task: f.task.name }) },
      ]),
  );
const whichTask = (tasks: readonly TaskJson[], prompt: string, wish: (t: TaskJson) => Wish): Plan | null =>
  asks(
    'task',
    prompt,
    tasks.slice(0, MOST).map((x) => [x.title, wish(x)]),
  );
