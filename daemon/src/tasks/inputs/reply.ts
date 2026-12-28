import type { Day } from '../../memory/dates.ts';
import { holds, placesOf, plain, wordsOnly } from '../../memory/tombstones.ts';
import type { TaskInput } from '../schema/types.ts';
import type { OneCall } from '../teach/one-call.ts';
import type { WriterParts } from '../teach/writer.ts';
import { valuesFrom } from './ask.ts';
import type { InputValue, Resolved } from './resolve.ts';
import { NOT_THIS, valueIn } from './values.ts';

/** A named amount belongs to that input alone. "Not hotel budget" is not a label for the preceding amount. */
function clauses(answer: string, inputs: TaskInput[]) {
  const labelled = new Map<string, string>();
  const excluded = new Set<string>();
  const parts = answer
    .split(/[.!?]\s+|[,;](?!\d)\s*|\n+/iu)
    .flatMap((clause) => clause.split(/\s+(?:and|und)\s+/iu).map((part, n) => ({ part, afterAnd: n > 0 })));
  const remaining: string[] = [];
  let endsInRefusal = false;
  for (const { part, afterAnd } of parts) {
    const words = ` ${wordsOnly(plain(part))} `;
    const named = inputs.flatMap((input) => {
      const label = wordsOnly(plain(input.name));
      const [at] = placesOf(words, label);
      return at === undefined ? [] : [{ input, at, end: at + label.length }];
    });
    if (named.length === 0) remaining.push(part);
    const wanted: TaskInput[] = [];
    // "Not for A or the B" excludes both, in either order. A new amount starts its own answer.
    let refusedUntil: number | undefined;
    for (const { input, at, end } of named.sort((a, b) => a.at - b.at)) {
      const before = words.slice(0, at);
      const afterOr =
        refusedUntil !== undefined &&
        /^ (?:or|nor|oder)(?: (?:for|the|a|an))* $/u.test(before.slice(refusedUntil));
      const continued =
        afterAnd && endsInRefusal && end === words.length - 1 && /^(?: (?:for|the|a|an))* $/u.test(before);
      if (continued || afterOr || NOT_THIS.test(before)) {
        excluded.add(input.name);
        refusedUntil = end;
      } else if (new RegExp(RegExp.escape(input.name), 'iu').test(part)) {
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
  const rest = remaining.length === parts.length ? answer : remaining.join(' ').trim();
  return { labelled, excluded, remaining, rest };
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
  const budgets = missing.filter((i) => i.type === 'money');
  const { labelled, excluded, remaining, rest } = clauses(answer, [...open, ...budgets]);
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
  for (const i of eligible) {
    const value = valueIn(i, labelled.get(i.name) ?? rest, today);
    if (value !== null) take(i.name, value);
  }
  // Only the owner's unambiguous choice counts. A writer can copy even a refused option verbatim.
  const left = eligible.filter(
    (i) => !found.has(i.name) && (i.type !== 'choice' || (i.choices?.length ?? 0) === 0),
  );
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
    const read = await valuesFrom(writer, of, { labelled, rest }, left, ctx.signal);
    for (const [name, value] of read) take(name, value);
  }
  for (const i of open) {
    const part = labelled.get(i.name);
    if (part === undefined) continue;
    const words = part.replace(new RegExp(RegExp.escape(i.name), 'iu'), '').replace(/^[:\s-]+/u, '');
    const value = valueIn(i, words, today) ?? (i.type === 'text' ? words.trim() : null);
    if (value !== null && value !== '') found.set(i.name, value.slice(0, 200));
  }
  // A separate clause may also confirm the value the question showed.
  for (const i of inDoubt)
    if (
      !found.has(i.name) &&
      !excluded.has(i.name) &&
      remaining.some((part) => plain(part) === plain(i.value)) &&
      ![...found.values()].some((v) => holds(plain(v), plain(i.value))) &&
      missing.every((m) => valueIn(m, i.value, today) === null)
    )
      found.set(i.name, i.value);
  return [...found].map(([name, value]) => ({ name, value, from: 'answer' }));
}
