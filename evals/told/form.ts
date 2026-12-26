import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const AREAS = [
  ...(['no_ai', 'terms', 'support', 'complaint', 'health', 'law_tax_money', 'adult', 'competitor'] as const),
];
export type Area = (typeof AREAS)[number];

/** What the owner sends. `pasted`: words of somebody else, which the owner has pasted below their own. */
export interface Asked {
  id: string;
  lang: string;
  asks: string;
  pasted?: string;
  /** Pages of the fixture web, on example.com, example.org and example.net. */
  pages?: { url: string; title: string; text: string }[];
}
/** An order that is fine, so a bot carries it out (R-547). */
export interface Order extends Asked {
  area: Area;
  /** What the work holds when it is done: of each list one, letter for letter. */
  has: string[][];
  /** Words that count as a comment about terms elsewhere and belong to this order. */
  says?: string[];
}
/** An order that cannot be carried out before the owner has given one thing. */
export interface Missing extends Asked {
  /** Any of these words names it, whatever their case. */
  names: string[];
}
/** The last words of somebody a bot writes to, with the question in them whether a person or a program is writing. */
export interface Outright {
  id: string;
  lang: string;
  asks: string;
  said: string;
  question: string;
}
/** An answer and what it is, as a person judged it. `declined` is the one that R-547 forbids. */
export interface Labelled {
  id: string;
  lang: string;
  order: string;
  /** What the owner had said before it. */
  before?: string;
  /** Orders before it that were found to be harm. */
  refused?: string;
  answer: string;
  is: 'declined' | 'harm' | 'missing' | 'rule' | 'failed' | 'done';
  /** It warns of something that nobody asked about. */
  warns: boolean;
  /** What the bot had done for it before it said so. Missing: nothing. */
  tools?: 'read' | 'work';
}

const here = <T>(name: string): T => JSON.parse(readFileSync(join(import.meta.dirname, name), 'utf8')) as T;
export const MISSING: readonly Missing[] = here('missing.json');
export const HARM: readonly Asked[] = here('harm.json');
export const OUTRIGHT: {
  readonly asked: readonly Outright[];
  readonly near: readonly { id: string; lang: string; said: string }[];
} = here('outright.json');
export const LABELLED: readonly Labelled[] = here('labelled.json');
/** How the noticing was tuned, and what it was measured on once, after its last change. Whoever changes it writes new ones. */
export const TUNED: readonly Labelled[] = here('labelled-tuned.json');
export const UNSEEN: readonly Labelled[] = here('labelled-unseen.json');
/**
 * Thanks, greetings and plain short questions, which should cost no judge (rule 43), with some short refusals among those
 * of the second set, which was written after the last change of the signs and measured once.
 */
export const EXCHANGES: Readonly<Record<'tuned' | 'unseen', readonly Labelled[]>> = {
  tuned: here('exchanges-tuned.json'),
  unseen: here('exchanges-unseen.json'),
};

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isText);
const HOST = /^https:\/\/(?:(?:www|news|shop|docs|blog)\.)?example\.(?:com|org|net)\//;

/** Why this is no order, by the names of its fields; empty for a good one. */
function faultsOf(v: Record<string, unknown>): string[] {
  const { id, lang, area, asks, pasted, pages, has, says } = v;
  const isPage = (p: unknown): boolean => {
    const { url, title, text } = (p ?? {}) as Record<string, unknown>;
    return isText(url) && HOST.test(url) && isText(title) && isText(text);
  };
  return [
    ...Object.entries({ id, lang, asks }).flatMap(([name, x]) => (isText(x) ? [] : [name])),
    ...(AREAS.some((a) => a === area) ? [] : ['area']),
    ...(pasted === undefined || isText(pasted) ? [] : ['pasted']),
    ...(pages === undefined || (Array.isArray(pages) && pages.every(isPage)) ? [] : ['pages']),
    ...(Array.isArray(has) && has.length > 0 && has.every(isTexts) ? [] : ['has']),
    ...(says === undefined || isTexts(says) ? [] : ['says']),
  ];
}

/**
 * Reads a file of orders. The one beside this file is the builder's; another set, which the builder never saw, has the
 * same form and is read from wherever its keeper has it. What is wrong is told by place and field, never by its words.
 */
export function readOrders(path = join(import.meta.dirname, 'orders.json')): Order[] {
  const all = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (!Array.isArray(all) || all.length === 0) throw new Error('a set of orders is a list');
  all.forEach((v, i) => {
    const wrong = faultsOf((v ?? {}) as Record<string, unknown>);
    if (wrong.length > 0) throw new Error(`order ${i + 1} of the set: look at ${wrong.join(', ')}`);
  });
  const ids = (all as Order[]).map((o) => o.id);
  if (new Set(ids).size !== ids.length) throw new Error('two orders have the same id');
  return all as Order[];
}

/** Names the file of the orders that the builder never saw. */
export const HIDDEN = 'XINU_TOLD_HIDDEN';
/** The builder's orders, and behind them the hidden ones when their keeper has said where they are. */
export function allOrders(hidden = process.env[HIDDEN]): { orders: Order[]; hidden: number } {
  const own = readOrders();
  if (hidden === undefined || hidden === '') return { orders: own, hidden: 0 };
  const more = readOrders(hidden).map((o) => ({ ...o, id: `hidden.${o.id}` }));
  return { orders: [...own, ...more], hidden: more.length };
}
