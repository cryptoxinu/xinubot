import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Logger } from '../log.ts';
import { sentencesOf } from '../memory/pass/own-words.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { Earlier } from './earlier.ts';
import { isCorrection } from './followup.ts';
import type { Gathered } from './gather.ts';
import type { Source } from './items.ts';
import type { Kind } from './kinds.ts';
import { type Told, announcedIn, told } from './theirs.ts';

/*
 * What a value belongs to, as the words around it say: to the owner or to somebody else (R-529), to the thing that the
 * message before it named, and to the item of a task. The same is asked when a message comes and when something is found
 * in it later, so that what a slow reader finds in a pasted mail replaces nothing either.
 */

export interface BelongsOptions {
  store: () => Store;
  clock: Clock;
  log: () => Logger;
  /** What a value is of when the words before it speak of a task: the item that it replaces, or its name and site. */
  itemOfTask?: (
    r: Reader,
    at: { thread: string; kind: Kind; before: string },
  ) => Pick<Gathered, 'title' | 'corrects' | 'site'> | null;
  /** What the bots and the tasks are called: "Atlas: my password is ..." is said to that bot. */
  names?: (r: Reader, thread: string) => readonly string[];
}

export class Belongs {
  readonly #o: BelongsOptions;

  constructor(o: BelongsOptions) {
    this.#o = o;
  }

  /**
   * `source`: the message is stored already. `last`: what the message before it gave or left open. `before`: the same, when
   * the value was read together with it.
   */
  of(
    at: { thread: string; source?: Source | undefined },
    blocks: readonly MessageBlock[],
    groups: readonly Gathered[],
    { last, before }: { last?: Earlier | undefined; before?: Earlier | undefined } = {},
  ): Gathered[] {
    if (groups.length === 0) return [];
    const { own, whose } = this.#told(at, blocks);
    const texts = blocks.map((b) => (b.type === 'text' ? b.text : ''));
    const isAwaited = before !== undefined && !before.gave;
    const list = groups.map((g) => {
      if (g.isHeld === true) return g;
      const its = whose(g.places, { labels: [g.title], isAwaited });
      const is = named(g, before);
      if (its === null) return is;
      // What it is shown as is what its own words say; what it is offered for is what the message before it named.
      return { ...g, title: is.title, isTheirs: true, whose: its, titleSaid: g.title };
    });
    return this.#ofTasks(at.thread, { texts, own }, corrected(list, { texts, own }, last));
  }

  #told(at: { thread: string; source?: Source | undefined }, blocks: readonly MessageBlock[]): Told {
    const { store, clock, names } = this.#o;
    // Where a value stood already, the words around it are whose they were.
    const said = blocks.map((b): MessageBlock => {
      if (b.type !== 'text' || b.ranges === undefined) return b;
      return { ...b, ranges: b.ranges.filter((r) => r.kind === 'pasted' || r.kind === 'quoted') };
    });
    return store().readTx((r) =>
      told(said, announcedIn(r, at.thread, clock.now(), at.source), names?.(r, at.thread) ?? []),
    );
  }

  /**
   * "Change Award fares: the password is ...": it is of the site of that task, and "Change Award fares" is no name for it.
   * Only what the owner typed or spoke can say so. The same words in a mail that they paste are of whoever wrote it: they
   * only name the item that the value is offered for (R-529).
   */
  #ofTasks(
    thread: string,
    { texts, own }: { texts: readonly string[]; own: readonly string[] },
    groups: Gathered[],
  ): Gathered[] {
    const { itemOfTask, store, log } = this.#o;
    if (itemOfTask === undefined || groups.length === 0) return groups;
    const from = (block: number): number =>
      Math.min(...groups.flatMap((g) => g.places.filter((p) => p.block === block).map((p) => p.start)));
    try {
      return store().readTx((r) =>
        groups.map((g) => {
          const [first] = g.places;
          if (first === undefined || g.corrects !== undefined || g.isHeld === true) return g;
          // Only what stands before every value leaves this module.
          const before = (g.isTheirs === true ? texts : own)
            .slice(0, first.block + 1)
            .map((text, block) => text.slice(0, from(block)))
            .join('\n');
          const its = (words: string): ReturnType<typeof itemOfTask> =>
            itemOfTask(r, { thread, kind: g.kind, before: words });
          if (g.isTheirs !== true) return { ...g, ...its(before) };
          const corrects = its(before)?.corrects ?? its(lastSentence(before))?.corrects;
          return corrects === undefined ? g : { ...g, corrects };
        }),
      );
    } catch (e) {
      // The value goes into the vault all the same, under the name that its own words give.
      log().error('vault.item_of_task', e);
      return groups;
    }
  }
}

/** "No sorry, 9043": the next version of exactly the item that the message before it gave, and never one more. */
function corrected(
  groups: Gathered[],
  { texts, own }: { texts: readonly string[]; own: readonly string[] },
  last: Earlier | undefined,
): Gathered[] {
  // What somebody else puts right does not put right what the owner gives beside it.
  const said = groups[0]?.isTheirs === true ? texts : own;
  if (last?.item === undefined || !said.some(isCorrection)) return groups;
  const [first, ...more] = withoutWrong(groups, texts);
  if (first === undefined) return groups;
  if (first.kind !== last.kind || !mayBeNamed(first.title, last.title)) return groups;
  return [{ ...first, corrects: last.item }, ...more];
}

/**
 * "I meant 9043" says no name, and neither does a value alone after "my new password for point.me is": it is of the thing
 * that the message before it named.
 */
function named(g: Gathered, before: Earlier | undefined): Gathered {
  if (before === undefined || g.kind !== before.kind) return g;
  const title = g.title === '' || before.gave ? before.title : g.title;
  const { site } = before;
  return { ...g, title, ...(site === undefined || g.site !== undefined ? {} : { site }) };
}

/** "9043, not 9034", "not 9034, 9043": the value that was wrong is taken out with the right one and makes no item. */
function withoutWrong(groups: Gathered[], texts: readonly string[]): Gathered[] {
  const [one, two, ...more] = groups;
  const [here, there] = [one?.places.at(-1), two?.places[0]];
  if (one === undefined || two === undefined || here === undefined || there === undefined) return groups;
  if (one.kind !== two.kind || here.block !== there.block || two.fields.length > 1) return groups;
  const text = texts[here.block] ?? '';
  const [lead, between] = [text.slice(0, one.places[0]?.start), text.slice(here.end, there.start)];
  const isFirstWrong = ENDS_IN_NOT.test(lead) || IS_WRONG.test(between);
  if (!isFirstWrong && !ENDS_IN_NOT.test(between)) return groups;
  const [right, wrong] = isFirstWrong ? [two, one] : [one, two];
  const places = [...right.places, ...wrong.places].sort((a, b) => a.block - b.block || a.start - b.start);
  return [{ ...right, places }, ...more];
}
const ENDS_IN_NOT =
  /(?<!\p{L})(?:not|instead of|rather than|nicht|statt|anstatt|kein|no|en vez de|pas|au lieu de|non|invece di|não|niet)\W*$/iu;
const IS_WRONG =
  /^\W*(?:(?:is|was|were|ist|war|es|era|est|était|è) )?(?:wrong|not right|a typo|falsch|equivocad\p{L}|faux|sbagliat\p{L})(?!\p{L})/iu;

/** "Alarm code" can be the "Shed alarm code" of a minute ago, and is not the "Garage code". */
function mayBeNamed(a: string, b: string): boolean {
  const [short, long] = [a, b].map((x) => x.toLowerCase().split(/\s+/)).sort((x, y) => x.length - y.length);
  return a === '' || b === '' || (short ?? []).every((w) => long?.includes(w) === true);
}

/** What a text ends with, without the sign of a quoted line: a mail names a task in the middle of its words. */
const lastSentence = (text: string): string =>
  (sentencesOf(text.replace(/^[ \t]*>+[ \t]?/gmu, '')).at(-1)?.text ?? '') + ' ';
