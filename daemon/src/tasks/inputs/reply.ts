import type { Day } from '../../memory/dates.ts';
import { holds, placesOf, plain, wordsOnly } from '../../memory/tombstones.ts';
import type { TaskInput } from '../schema/types.ts';
import { amountsIn } from '../teach/checks.ts';
import type { OneCall } from '../teach/one-call.ts';
import { meant } from '../teach/words.ts';
import type { WriterParts } from '../teach/writer.ts';
import { valuesFrom } from './ask.ts';
import { labelOf, numericText, prefixOf, startsField } from './labels.ts';
import type { InputValue, Resolved } from './resolve.ts';
import { type Budgets, barePrices, budgetsIn } from './budgets.ts';
import { ownPart, pairedPrices, withoutRefused, ownWords, namedBudgets, priceFor } from './said.ts';
import { NOT_THIS, amountSpans, continuesRefusal, pricesIn, readForReply, valueIn } from './values.ts';

/** "Sixt with my hotel budget" still names a company. Neither the label nor its amount is a choice. */
function besideBudget(part: string, named: { input: TaskInput }[]): string {
  let words = part;
  for (const { start, end } of amountsIn(part).reverse()) {
    words = words.slice(0, start) + ' ' + words.slice(end);
  }
  for (const { input } of named) {
    if (input.type !== 'money') return '';
    const label = labelOf(input);
    if (!label.test(words)) return '';
    words = words.replace(label, ' ');
  }
  return words;
}

interface ReplySpan {
  start: number;
  end: number;
  kind: 'label' | 'amount' | 'stop';
  priced?: boolean;
}

const QUESTION =
  /^\s*(?:\p{L}+n['’]t|is|are|was|were|do|does|did|can|could|would|should|will|may|might|shall|must|have|has|had|what|when|where|why|which|how)(?!\p{L})/iu;
/** "Is that right?" asks about what was said before it, also on the line above. */
const ASKS_BACK =
  /^\s*(?:\p{L}+(?:['’]t)?\s+)?(?:that|this|it|those|these|right|correct|ok(?:ay)?)(?!\p{L})[^\n.!;]*[?？]/iu;

/**
 * Which clause of a sentence its question begins with. It takes every price of the sentence along, whatever it asks, so
 * that none is taken for an answer. A count said before it stands, unless the question is about that.
 */
function askedFrom(clauses: { text: string; isPriced: boolean }[]): number {
  const price = clauses.findIndex((c) => c.isPriced);
  const lead = clauses.findIndex((c) => QUESTION.test(c.text));
  if (price < 0) return lead < 0 || ASKS_BACK.test(`${clauses[lead]!.text}?`) ? 0 : lead;
  return lead < 0 ? price : Math.min(price, lead);
}

/** A comma or wrap can fall inside a label or its answer. A question stays whole and answers nothing. */
function partsOf(answer: string, inputs: TaskInput[]): string[] {
  const { text, counts, prefixes, afterPrefix } = numericText(answer, inputs);
  const amounts = amountSpans(text, counts, answer, inputs);
  const spans: ReplySpan[] = amounts.map((span) => ({ ...span, kind: 'amount' }));
  for (const input of inputs) {
    if (input.type !== 'money' && input.type !== 'number') continue;
    for (const match of answer.matchAll(labelOf(input))) {
      const start = match.index;
      spans.push({ start, end: start + match[0].length, kind: 'label' });
    }
  }
  const separators = [...text.matchAll(/[.!?？](?:\s+|$)|(?:;|,(?!\d))\s*|\n+|\s+(?:and|und)\s+/giu)];
  for (const m of separators) {
    const end = m.index + m[0].length;
    if (/^[,\n]/u.test(m[0])) {
      const following = text.slice(end).trimStart();
      if (!startsField(following, afterPrefix.get(text.length - following.length), inputs)) continue;
    }
    spans.push({ start: m.index, end, kind: 'stop' });
  }
  // Bind only neighbours. Another label, value or sentence starts its own answer.
  spans.sort((a, b) => a.start - b.start);
  for (const [index, span] of spans.entries()) {
    const next = spans[index + 1];
    if (span.kind === 'label' && prefixes.has(span.start) && next?.kind === 'amount') {
      span.end = Math.max(span.end, next.start);
    }
  }
  const cuts: RegExpExecArray[] = [];
  let sentence = 0;
  let from = 0;
  let index = 0;
  let through = 0;
  for (const m of separators) {
    while (index < spans.length && spans[index]!.start < m.index) {
      through = Math.max(through, spans[index++]!.end);
    }
    if (m.index < through) continue;
    if (/^[?？]/u.test(m[0])) {
      const starts = [from, ...cuts.slice(sentence).map((c) => c.index + c[0].length)];
      const clauses = starts.map((start, n) => {
        const end = cuts[sentence + n]?.index ?? m.index;
        const isPriced = spans.some((s) => s.priced && s.start >= start && s.start < end);
        return { text: text.slice(start, end), isPriced };
      });
      cuts.length = sentence + askedFrom(clauses);
    }
    cuts.push(m);
    const isEnd = m[0].startsWith('\n') ? !ASKS_BACK.test(text.slice(m.index)) : /^[.!?？;]/u.test(m[0]);
    if (isEnd) [sentence, from] = [cuts.length, m.index + m[0].length];
  }
  // Keep the separators. "Not Hertz, Sixt" and "not Hertz and Sixt" give different answers.
  const parts: string[] = [];
  let start = 0;
  for (const m of cuts) {
    parts.push(answer.slice(start, m.index), answer.slice(m.index, m.index + m[0].length));
    start = m.index + m[0].length;
  }
  return [...parts, answer.slice(start)];
}

/** A named amount belongs to that input alone. "Not hotel budget" is not a label for the preceding amount. */
function clauses(answer: string, inputs: TaskInput[], open: TaskInput[]) {
  const labelled = new Map<string, string>();
  const excluded = new Set<string>();
  const parts = partsOf(answer, inputs);
  const remaining: string[] = [];
  const rest = [...parts];
  const choices = [...parts];
  let endsInRefusal = false;
  let unfinished = '';
  for (let n = 0; n < parts.length; n += 2) {
    const part = parts[n] ?? '';
    const separator = parts[n - 1] ?? '';
    // Check before plain() drops punctuation. A question cannot confirm a remembered value.
    const tentative = /[?？]\s*$/u.test(part) || /^[?？]/u.test(parts[n + 1] ?? '');
    const words = ` ${wordsOnly(plain(part))} `;
    // A line ending in "not for" still needs its object, even if the next line starts with "the".
    const lead = unfinished;
    unfinished = parts[n + 1]?.startsWith('\n') ? (NOT_THIS.exec(lead + words)?.[0] ?? '') : '';
    const named = inputs.flatMap((input) => {
      // "Passengers: 2" owns the clause. In "2 passengers with Hertz" the noun only qualifies 2.
      if (input.type === 'number' && !open.includes(input) && !prefixOf(input).test(part)) return [];
      const label = wordsOnly(plain(input.name));
      const [at] = placesOf(words, label);
      return at === undefined ? [] : [{ input, at, end: at + label.length }];
    });
    if (named.length === 0 && !tentative) remaining.push(part);
    else {
      choices[n] = tentative ? '' : besideBudget(part, named);
      // Remove the labelled clause without joining two separate answers across it.
      rest[n] = '';
      if (n + 1 < parts.length) rest[n + 1] = '';
      if (n > 0 && !/^[.!?]/u.test(separator)) rest[n - 1] = '\n';
    }
    const wanted: TaskInput[] = [];
    // "Not for A or the B" excludes both, in either order. A new amount starts its own answer.
    let refusedUntil: number | undefined;
    for (const { input, at, end } of named.sort((a, b) => a.at - b.at)) {
      const before = words.slice(0, at);
      const afterOr = refusedUntil !== undefined && continuesRefusal(before.slice(refusedUntil));
      const continued = endsInRefusal && end === words.length - 1 && continuesRefusal(separator + before);
      if (tentative || continued || afterOr || NOT_THIS.test(lead + before)) {
        excluded.add(input.name);
        refusedUntil = end;
      } else if (labelOf(input).test(part)) {
        // A positive label must still be removable from the original text below.
        wanted.push(input);
      }
    }
    endsInRefusal = refusedUntil === words.length - 1;
    const [only] = wanted;
    if (wanted.length === 1 && only !== undefined) {
      const before = labelled.get(only.name);
      labelled.set(only.name, before === undefined ? part : `${before} ${part}`);
    }
  }
  return { labelled, excluded, remaining, rest: rest.join('').trim(), choices: choices.join('') };
}

/**
 * The budgets that these words leave open. A price settles one only when no other could be meant: neither a second one in
 * the same words, nor one without a label that comes after a labelled one. "Hotel budget: 180 EUR. Hmm, 220 EUR" can
 * correct the first or answer the next question. "220 EUR for the flight" says which.
 */
function unsettled(answer: string, inputs: TaskInput[], today: Day, isCounting: boolean) {
  const budgets = inputs.filter((i) => i.type === 'money');
  const open = new Set<string>();
  const parts = partsOf(answer, inputs).filter((_, n) => n % 2 === 0);
  let last: { input: TaskInput; prices: Set<number> } | undefined;
  for (const part of parts) {
    const prices = pricesIn(part, today, isCounting);
    if (prices.size === 0) continue;
    const [named, ...others] = budgets.filter((i) => labelOf(i).test(part));
    if (named !== undefined) {
      if (prices.size > 1 && others.length === 0) open.add(named.name);
      last = { input: named, prices };
    } else {
      // "180 EUR for the hotel" is no answer about the flight, even when only that was asked for.
      const said = meant(part);
      const about = budgets.filter((i) => ownWords(i, budgets).some((w) => said.has(w)));
      for (const i of budgets)
        if (about.length > 0 ? !about.includes(i) : last !== undefined)
          if (!labelOf(i).test(answer)) open.add(i.name);
      // The same price once more says nothing new of the first, and nothing of the others.
      const { input, prices: before } = last ?? {};
      if (about.length === 0 && input && [...prices].some((p) => !before?.has(p))) open.add(input.name);
    }
  }
  return open;
}

const CAN_BE_REFUSED: ReadonlySet<string> = new Set(['date', 'days', 'person', 'place', 'airport']);
/** A prose answer cannot fill a budget via the ordinary field reader, even if a price stands alone in a clause. */
export async function replyInputs(
  writer: WriterParts,
  ctx: OneCall & { signal: AbortSignal; stepId: string },
  inputs: TaskInput[],
  pending: Resolved & { maybe?: Budgets['maybe']; refused?: string[] },
  said: string,
  today: Day,
): Promise<Budgets> {
  const answer = ownPart(said);
  const budgets = inputs.filter((i) => i.type === 'money');
  const changes = namedBudgets(answer, budgets).map((i) => i.name);
  const run = {
    ...pending,
    inputs: pending.inputs.filter((i) => !pending.refused?.includes(i.name)),
    missing: [...new Set([...pending.missing, ...changes])].filter(
      // A refusal blocks fallback and further questions. A new answer may name that field again.
      (name) => !pending.refused?.includes(name) || changes.includes(name) || pending.missing.length === 1,
    ),
  };
  const open = run.inputs.filter((i) => i.isOpen && budgets.some((b) => b.name === i.name));
  const names = budgets
    .filter((i) => run.missing.includes(i.name) || open.some((x) => x.name === i.name))
    .map((i) => i.name);
  const proposed = (run.maybe ?? []).filter((i) => names.includes(i.name));
  if (names.length === 0 || barePrices(answer, inputs)) {
    return { values: await readFields(writer, ctx, inputs, run, answer, today), maybe: [], refused: [] };
  }
  const [fields, read] = await Promise.all([
    readFields(writer, ctx, inputs, run, answer, today, true),
    budgetsIn(writer, ctx, names, answer, proposed, budgets),
  ]);
  return { ...read, values: [...fields, ...read.values] };
}

/** One answer to a task question. Only values taken from the same unlabelled words compete with one another. */
export async function readFields(
  writer: WriterParts,
  ctx: OneCall & { signal: AbortSignal },
  inputs: TaskInput[],
  run: Resolved,
  answer: string,
  today: Day,
  skipMoney = false,
): Promise<InputValue[]> {
  const missing = inputs.filter((i) => run.missing.includes(i.name));
  const budgets = inputs.filter((i) => i.type === 'money');
  const inDoubt = missing.length === 0 ? [] : run.inputs.filter((i) => i.isOpen === true);
  const open = inputs.filter((i) => inDoubt.some((x) => x.name === i.name));
  // A settled budget can start a refusal even though the question no longer lists it.
  const labels = inputs.filter((i) => i.type === 'money' || i.type === 'number' || open.includes(i));
  const { labelled, excluded, remaining, rest, choices } = clauses(answer, labels, open);
  // Neither code nor the writer may use unlabelled words for an explicitly excluded input.
  const eligible = missing.filter((i) => labelled.has(i.name) || !excluded.has(i.name));
  const found = new Map<string, string>();
  // A labelled clause has its own price. Only the other fields compete for a bare amount.
  const unlabelled = eligible.filter((i) => i.type === 'money' && !labelled.has(i.name)).map((i) => i.name);
  const bare = budgets.length > 1 && barePrices(rest, inputs);
  const shared = new Set<string>();
  const take = (name: string, value: string): void => {
    if (!labelled.has(name)) {
      if (shared.has(value)) return;
      shared.add(value);
    }
    found.set(name, value);
  };
  const isCounting = missing.some((i) => i.type === 'number');
  const doubted = unsettled(answer, labels, today, isCounting);
  const paired = pairedPrices(
    answer,
    budgets,
    (i, words) => {
      const heard = meant(words);
      return labelOf(i).test(words) || ownWords(i, budgets).some((w) => heard.has(w));
    },
    (words) => pricesIn(words, today, isCounting),
  );
  const left: TaskInput[] = [];
  const replacements = new Map<string, string>();
  for (const i of [...eligible, ...open]) {
    if (skipMoney && i.type === 'money') continue;
    const pair = open.includes(i) ? undefined : paired?.get(i.name);
    const priced = pair === undefined ? null : valueIn(i, pair, today);
    if (priced !== null) {
      found.set(i.name, priced);
      continue;
    }
    const part = labelled.get(i.name);
    if (i.type === 'money' && part === undefined && bare && !priceFor(rest, budgets, i.name, unlabelled))
      continue;
    let words = part ?? (i.type === 'choice' ? choices : rest);
    if (open.includes(i)) {
      // Only an explicit label can correct a disputed value. Check replacements in the same call.
      if (part === undefined) continue;
      if (i.type !== 'money' && i.type !== 'number') {
        words = part.replace(labelOf(i), '').replace(/^[:\s-]+/u, '');
        const value = valueIn(i, words, today) ?? (i.type === 'text' ? words.trim() : null);
        if (value !== null && value !== '') take(i.name, value.slice(0, 200));
        continue;
      }
    }
    const isRefusable = CAN_BE_REFUSED.has(i.type);
    const kept = isRefusable ? withoutRefused(words) : words;
    if (kept !== words && !/[\p{L}\p{N}]/u.test(kept)) continue;
    const { value, replacement } = readForReply(i, kept, today);
    if (i.type === 'money' && value !== null) {
      const isRivalled = part === undefined && pricesIn(rest, today, isCounting).size > 1;
      if (isRivalled || doubted.has(i.name)) continue;
    }
    if (value !== null) take(i.name, value);
    // The writer cannot pick between alternatives, reuse a count or settle a fixed choice.
    else if (i.type === 'money' || i.type === 'number') {
      if (replacement !== undefined) {
        replacements.set(i.name, replacement);
        left.push(i);
      }
    } else if (i.type !== 'choice' || !i.choices?.length) left.push(i);
  }
  const isRefusal = (name: string): boolean =>
    left.some((i) => i.name === name && CAN_BE_REFUSED.has(i.type));
  const [only] = left;
  const isFree = only !== undefined && ['text', 'place', 'person'].includes(only.type);
  // With one thing to say, the sentence is the answer to it.
  if (left.length === 1 && missing.length === 1 && isFree && rest.trim() !== '') {
    take(
      only.name,
      rest
        .trim()
        .replace(/[.!]+$/u, '')
        .slice(0, 200),
    );
  } else if (left.length > 0) {
    const of = { runId: ctx.runId, bot: ctx.bot, space: ctx.space, threadId: ctx.threadId };
    const read = await valuesFrom(writer, of, { labelled, rest, replacements }, left, ctx.signal);
    for (const [name, value] of read) {
      // A day that was only refused is no answer, whoever reads it.
      const words = labelled.get(name) ?? rest;
      const isNamed = holds(plain(words), plain(value));
      if (!isNamed || holds(plain(withoutRefused(words)), plain(value)) || !isRefusal(name))
        take(name, value);
    }
  }
  // A labelled answer takes precedence even when its correction could not be verified.
  for (const i of inDoubt)
    if (
      !(skipMoney && budgets.some((b) => b.name === i.name)) &&
      !found.has(i.name) &&
      !labelled.has(i.name) &&
      !excluded.has(i.name) &&
      remaining.some((part) => plain(part) === plain(i.value)) &&
      ![...found.values()].some((v) => holds(plain(v), plain(i.value))) &&
      missing.every((m) => valueIn(m, i.value, today) === null)
    )
      found.set(i.name, i.value);
  return [...found].map(([name, value]) => ({ name, value, from: 'answer' }));
}
