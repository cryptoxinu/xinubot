import { findChange } from '../../bots/home-log.ts';
import type { HomeRepo } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import { readJournal } from '../../memory/notes.ts';
import { nameIn, theirs } from '../../vault/replaced.ts';
import type { Kind } from '../../vault/kinds.ts';
import type { TaskJson } from '../schema/types.ts';
import { type Wish, bare, short } from './asks.ts';
import { available } from '../pick/available.ts';
import { taskOf } from './files.ts';
import { type Named, forAllIn, othersIn } from './keepers.ts';
import type { LastChange } from './last.ts';
import { takesThePlaceOf } from './matter.ts';
import { listed } from './receipt.ts';
import { type RuleLine, fileOfRules, rulesOf } from './rules.ts';
import { forAll, voiced } from './voice.ts';

/** One thing that the last answer changed, as the owner can speak of it. */
export interface Changed {
  kind: 'rule' | 'task' | 'value';
  /** What came or went, in the owner's words, and what it belongs to. */
  about: string;
  /** What it is called on a card and in the note for the model. */
  name: string;
  wish: Wish;
}

type At = { bot: string; space: string };
/** The bots by their names, for a change that is of others than the one that speaks. */
type AtAll = At & { bots: readonly Named[] };
/** What a task says, each place, step and rule by itself. */
const partsOf = (t: TaskJson | null): string[] =>
  t === null
    ? []
    : [...t.sources.map((s) => s.label), ...t.steps.map((s) => s.text), ...t.rules.map((x) => x.words)];
/** What stands in one of two lists alone. */
const apart = (a: readonly string[], b: readonly string[]): string[] => [
  ...a.filter((x) => !b.includes(x)),
  ...b.filter((x) => !a.includes(x)),
];
export const sayRule = (l: Pick<RuleLine, 'home' | 'words'>): string =>
  `"${bare(voiced(l.home === 'all_bots_rule' ? forAll(l.words) : l.words))}"`;

/** The rules that came with a change of the owner's rules, and those that went with it. */
export function rulesBeside(
  home: HomeRepo,
  r: Reader,
  w: At,
  version: string,
): { came: RuleLine[]; went: RuleLine[] } {
  const { before, after } = home.sides(r, version);
  const [was, is] = [rulesOf(before, w.bot, w.space), rulesOf(after, w.bot, w.space)];
  const without = (a: RuleLine[], b: RuleLine[]): RuleLine[] =>
    a.filter((x) => !b.some((y) => y.home === x.home && y.line === x.line));
  return { came: without(is, was), went: without(was, is) };
}

/** What a tap has ended for other bots: words of the rule that came, of those that went, or the name of a bot. */
function ofOthers(home: HomeRepo, r: Reader, others: readonly Named[], version: string): Changed {
  const { before, after } = home.sides(r, version);
  const names = others.map((b) => b.name);
  const went = others.flatMap(({ slug }) => {
    const path = fileOfRules('bot_rule', slug);
    const is = (after.read(path) ?? '').split('\n');
    return readJournal(before?.read(path) ?? '').filter((l) => !is.some((x) => x.includes(l.text)));
  });
  const came = forAllIn(null, after).filter((x) => went.some((l) => takesThePlaceOf(x, l.text)));
  return {
    ...{ kind: 'rule', about: [...names, ...went.map((l) => l.text), ...came].join(' ') },
    name: `${listed(names)}'s own rule`,
    wish: { do: 'undo', version },
  };
}

/** What a change is about, so that the owner's words can be held against it alone (R-529, TK-30). */
export function changedBy(home: HomeRepo, r: Reader, w: AtAll, x: LastChange): Changed {
  if ('replaced' in x) {
    const { item, source } = x.replaced;
    const its = r.prepare('SELECT kind, title FROM vault_items WHERE id = ?').get([item]);
    const [kind, title] = [String(its?.['kind'] ?? 'login') as Kind, String(its?.['title'] ?? '')];
    const name = theirs(kind, title).replace(/^your /u, 'the new ');
    return {
      ...{ kind: 'value', name, about: `password code number login key ${name} ${nameIn(title)}` },
      wish: { do: 'undo_value', item, source },
    };
  }
  const { version, task: id, title = '' } = x.receipt;
  if (id === undefined) {
    const { came, went } = rulesBeside(home, r, w, version);
    const [first] = [...came, ...went];
    const others = othersIn(findChange(r, version)?.paths ?? [], w.bot, w.bots);
    if (first === undefined && others.length > 0) return ofOthers(home, r, others, version);
    return {
      ...{ kind: 'rule', about: [...came, ...went].map((l) => l.words).join(' ') },
      name: first === undefined ? 'the rule' : `the rule ${short(sayRule(first), 80)}`,
      wish: { do: 'undo', version },
    };
  }
  const { before, after } = home.sides(r, version);
  const [was, is] = [
    taskOf(available(r, home, before), w.bot, id),
    taskOf(available(r, home, after), w.bot, id),
  ];
  const parts = apart(partsOf(is), partsOf(was));
  const isWhole = was === null || is === null;
  const called = is?.title ?? was?.title ?? title;
  return {
    ...{ kind: 'task', about: [called, ...parts].join(' ') },
    name:
      isWhole || parts[0] === undefined
        ? `the task ${called}`
        : `${called}: ${bare(short(voiced(parts[0])))}`,
    wish: { do: 'undo', version, task: id },
  };
}
