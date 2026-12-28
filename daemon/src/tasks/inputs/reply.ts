import type { Day } from '../../memory/dates.ts';
import { holds, placesOf, plain, wordsOnly } from '../../memory/tombstones.ts';
import type { TaskInput } from '../schema/types.ts';
import { amountsIn } from '../teach/checks.ts';
import type { OneCall } from '../teach/one-call.ts';
import type { WriterParts } from '../teach/writer.ts';
import { valuesFrom } from './ask.ts';
import { COUNT_BEFORE, labelOf, numericText, prefixOf, qualifiesAmount, startsField } from './labels.ts';
import type { InputValue, Resolved } from './resolve.ts';
import { NOT_THIS, amountSpans, continuesRefusal, readForReply, valueIn } from './values.ts';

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
  field?: TaskInput;
  counted?: boolean;
  priced?: boolean;
}

const QUESTION =
  /^\s*(?:\p{L}+n['’]t|is|are|was|were|do|does|did|can|could|would|should|will|may|might|shall|must|have|has|had|what|when|where|why|which|how|ist|sind|kann|können|wäre|wie)(?!\p{L})/iu;

interface Subject {
  cut: number;
  spans: ReplySpan[];
}

interface Question {
  start: number;
  cut: number;
  first: number;
  subject: Subject | undefined;
  refersBack: boolean;
}

/** When a question states a price, count nouns can qualify it. A named budget still owns its price. */
function asksAboutAnother(previous: ReplySpan[], current: ReplySpan[], text: string, start: number): boolean {
  const prior = previous.find((span) => span.field)?.field;
  const priced = current.some((span) => span.priced);
  const type = prior?.type ?? (previous.some((span) => span.priced) ? 'money' : 'number');
  const named = current.find((s) => {
    if (!s.field || s.counted) return false;
    if (s.field.type === 'money') return true;
    return !priced && (type !== 'money' || !qualifiesAmount(text.slice(start, s.start)));
  })?.field;
  if (prior && named) return prior !== named;
  if (named) return named.type !== type;
  return type !== 'money' && priced;
}

/** A comma or wrap can fall inside a label, its answer or a trailing question about that answer. */
function partsOf(answer: string, inputs: TaskInput[]): string[] {
  const { text, counts, prefixes, afterPrefix } = numericText(answer, inputs);
  const amounts = amountSpans(text, counts, answer, inputs);
  const spans: ReplySpan[] = amounts.map((span) => ({ ...span, kind: 'amount' }));
  for (const input of inputs) {
    if (input.type !== 'money' && input.type !== 'number') continue;
    for (const match of answer.matchAll(labelOf(input))) {
      const counted = input.type === 'number' && COUNT_BEFORE.test(answer.slice(0, match.index));
      const start = match.index;
      spans.push({ start, end: start + match[0].length, kind: 'label', field: input, counted });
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
  // Keep cuts provisional until the sentence ends. A question can start before its first field
  // ("Is the budget ... and ...?") or refer back across a comma ("150 euros, is that ...?").
  const cuts: RegExpExecArray[] = [];
  let question: Question | undefined;
  let subject: Subject | undefined;
  let clauseStart = 0;
  let first = 0;
  let index = 0;
  let through = 0;
  for (const m of separators) {
    while (index < spans.length && spans[index]!.start < m.index) {
      through = Math.max(through, spans[index++]!.end);
    }
    if (m.index < through) continue;
    const clause = text.slice(clauseStart, m.index);
    const lead = QUESTION.exec(clause);
    if (question === undefined && lead) {
      const body = clause.slice(lead[0].length).trimStart();
      const refersBack = /^(?:that|this|it|those|these|das|es)\b/iu.test(body);
      question = { start: clauseStart, cut: cuts.length, first, subject, refersBack };
    }
    if (/^[?？]/u.test(m[0])) {
      // The field or price can follow a parenthesis or a conjunction. Decide only
      // when the whole question is in hand, using the subject from before it began.
      if (question) {
        const prior = question.subject;
        const asked = spans.slice(question.first, index);
        const related =
          prior && (question.refersBack || !asksAboutAnother(prior.spans, asked, text, question.start));
        cuts.length = related ? prior.cut : question.cut;
      } else if (subject) cuts.length = subject.cut;
    }
    if (/^[.!?？;]/u.test(m[0])) question = undefined;
    const stop = spans[index]?.start === m.index;
    const next = spans[stop ? index + 1 : index];
    const atStart = next?.start === m.index + m[0].length;
    if (m[0].startsWith(',') && !stop && !atStart) {
      if (first < index) subject ??= { cut: cuts.length, spans: spans.slice(first, index) };
    } else if (!/^\s+(?:and|und)\s+$/iu.test(m[0]) || atStart) subject = undefined;
    cuts.push(m);
    first = stop ? index + 1 : index;
    clauseStart = m.index + m[0].length;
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

/** One answer to a task question. Only values taken from the same unlabelled words compete with one another. */
export async function replyInputs(
  writer: WriterParts,
  ctx: OneCall & { signal: AbortSignal },
  inputs: TaskInput[],
  run: Resolved,
  answer: string,
  today: Day,
): Promise<InputValue[]> {
  const missing = inputs.filter((i) => run.missing.includes(i.name));
  const inDoubt = missing.length === 0 ? [] : run.inputs.filter((i) => i.isOpen === true);
  const open = inputs.filter((i) => inDoubt.some((x) => x.name === i.name));
  // A settled budget can start a refusal even though the question no longer lists it.
  const labels = inputs.filter((i) => i.type === 'money' || i.type === 'number' || open.includes(i));
  const { labelled, excluded, remaining, rest, choices } = clauses(answer, labels, open);
  // Neither code nor the writer may use unlabelled words for an explicitly excluded input.
  const eligible = missing.filter((i) => labelled.has(i.name) || !excluded.has(i.name));
  const found = new Map<string, string>();
  const shared = new Set<string>();
  const take = (name: string, value: string): void => {
    if (!labelled.has(name)) {
      if (shared.has(value)) return;
      shared.add(value);
    }
    found.set(name, value);
  };
  const left: TaskInput[] = [];
  const replacements = new Map<string, string>();
  for (const i of [...eligible, ...open]) {
    const part = labelled.get(i.name);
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
    const { value, replacement } = readForReply(i, words, today);
    if (value !== null) take(i.name, value);
    // The writer cannot pick between alternatives, reuse a count or settle a fixed choice.
    else if (i.type === 'money' || i.type === 'number') {
      if (replacement !== undefined) {
        replacements.set(i.name, replacement);
        left.push(i);
      }
    } else if (i.type !== 'choice' || !i.choices?.length) left.push(i);
  }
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
    for (const [name, value] of read) take(name, value);
  }
  // A labelled answer takes precedence even when its correction could not be verified.
  for (const i of inDoubt)
    if (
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
