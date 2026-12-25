import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { predicateOf, shownKey, spoken } from '../../memory/predicates.ts';
import { Stems, isStop, wordsOf } from '../../memory/retrieve/stems.ts';
import { HIDDEN, UNSPACED, holds, plain } from '../../memory/tombstones.ts';
import type { ActionFacts, ToolContext } from '../../tools/types.ts';

/** A bot in a space: who asks or who is told. */
export interface Who {
  bot: string;
  space: string;
}
/** What is kept of something sensitive, as far as a text can say it. */
export interface Kept {
  predicate: string;
  value: string;
}

/**
 * What code can tell of a text that goes from one bot to another: whether something sensitive stands in it that the one may
 * know and the other may not (R-526). It compares words and numbers. A thing said in quite other words is not found.
 */
export class Telling {
  readonly #stems = new Stems();

  tells(r: Reader, from: Who, to: Who, text: string): boolean {
    return standsIn(this.#stems, text, keptFrom(r, from, to));
  }

  /** What the owner is asked about before it is told: the whole text. Nobody is there to ask in unattended work. */
  asks(
    { attended }: Pick<ToolContext, 'attended'>,
    to: Who,
    text: string,
    more: JsonObject = {},
  ): ActionFacts {
    if (!attended) throw refusal(to.bot, 'nobody is there to be asked about it');
    return {
      ...{ subject: null, risks: [], account: null, machine: 'host' },
      target: { bot: to.bot, ...more, tells: true },
      payload: new TextEncoder().encode(JSON.stringify({ text })),
    };
  }

  /** In the transaction that would tell it: nothing has come to be known since that the owner was not asked about. */
  requireAsked(
    r: Reader,
    { approved }: Pick<ToolContext, 'approved'>,
    o: { from: Who; to: Who; text: string },
  ): void {
    if (approved?.target['tells'] === true || !this.tells(r, o.from, o.to, o.text)) return;
    throw refusal(o.to.bot, 'the owner is asked about it first');
  }

  close(): void {
    this.#stems.close();
  }
}
const refusal = (bot: string, why: string): XinuError =>
  new XinuError(
    'policy_blocked',
    `this tells ${bot} something sensitive that it has not been told, and ${why}; leave it out (reason sensitive)`,
    { reason: 'sensitive' },
  );

/** Also what was so before: an old address is as much theirs as the new one. */
function keptFrom(r: Reader, from: Who, to: Who): Kept[] {
  if (from.bot === to.bot && from.space === to.space) return [];
  const rows = r
    .prepare(
      `SELECT f.scope, f.predicate, f.value, f.known_to, t.bot, t.space FROM facts f
       LEFT JOIN threads t ON 'thread:' || t.id = f.scope
       WHERE f.sensitivity = 'sensitive' AND f.value <> '(none)' AND f.id NOT IN (${HIDDEN})`,
    )
    .all()
    .map((row) => ({
      ...{ predicate: String(row['predicate']), value: String(row['value']) },
      isKnownBy(who: Who): boolean {
        const told = row['known_to'] === null ? null : (JSON.parse(String(row['known_to'])) as string[]);
        if (told !== null && !told.includes(who.bot)) return false;
        const places = ['owner', `space:${who.space}`, `bot:${who.bot}@${who.space}`];
        return (
          places.includes(String(row['scope'])) || (row['bot'] === who.bot && row['space'] === who.space)
        );
      },
    }));
  const known = new Set(rows.filter((k) => k.isKnownBy(to)).map((k) => plain(k.value)));
  return rows.filter((k) => k.isKnownBy(from) && !known.has(plain(k.value)));
}

/** Words of a value that alone say nothing about anybody. */
const WEAK =
  `yes no true false day week month year daily weekly monthly time once twice since euro dollar pound franc
  eur usd gbp chf mg mcg ml`.split(/\s+/);
const SHORTEST = 3;

/** Whether a text says one of these: its words, most often in another form, or its number. */
export function standsIn(stems: Stems, text: string, kept: readonly Kept[]): boolean {
  if (kept.length === 0) return false;
  const [weak = [], inText = [], ...rest] = stems.of([
    ...[WEAK.join(' '), text],
    ...kept.map((k) =>
      wordsOf(k.value)
        .filter((w) => !isStop(w))
        .join(' '),
    ),
    ...kept.map((k) => [spoken(k.predicate), ...(predicateOf(k.predicate)?.words ?? [])].join(' ')),
  ]);
  const [values, topicWords] = [rest.slice(0, kept.length), rest.slice(kept.length)];
  const [said, have, says] = [plain(text), new Set(inText), numbersIn(text)];
  const topics = new Set(stems.predicates(text, [...new Set(kept.map((k) => shownKey(k.predicate)))]));
  return kept.some((k, n) => {
    const words = values[n] ?? [];
    const telling = words.filter((w) => !weak.includes(w));
    const isNamed = topics.has(shownKey(k.predicate)) || topics.has(predicateOf(k.predicate)?.slug ?? '');
    // A word that only names the topic, as "street" does an address, says nothing of the value.
    if (isNamed && telling.some((w) => have.has(w) && topicWords[n]?.includes(w) !== true)) return true;
    const isWhole = holds(said, plain(k.value)) || (words.length > 0 && words.every((w) => have.has(w)));
    if (isWhole && (isNamed || telling.some((w) => w.length >= SHORTEST || UNSPACED.test(w)))) return true;
    return [...numbersIn(k.value)].some((x) => [...says].some((y) => isSameNumber(x, y)));
  });
}

const PHONE = 7;
/** A number of a phone is the same one with and without the code of its country. */
const isSameNumber = (a: string, b: string): boolean =>
  a === b || (Math.min(a.length, b.length) >= PHONE && (a.endsWith(b) || b.endsWith(a)));
/** The digits of every long number, however they are grouped. A year alone is none. */
function numbersIn(text: string): Set<string> {
  const found = text.normalize('NFKC').match(/\d(?:[\d\s().,/-]*\d)?(?:\s?k(?![\p{L}\p{N}]))?/giu) ?? [];
  const digits = found.map((x) => x.replace(/\D/g, '') + (/k$/i.test(x) ? '000' : ''));
  return new Set(digits.filter((d) => d.length >= 4 && !/^(?:19|20)\d\d$/.test(d)));
}
