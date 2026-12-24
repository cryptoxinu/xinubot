import { bytesFor, textTokens } from '../prompt/estimate.ts';
import { ends, headOf } from '../tools/cut.ts';
import { targetOf } from '../tools/outcome.ts';
import { type Entry, hands, has, plainText, textsOf } from './history.ts';
import { type Notes, notesOf } from './log.ts';
import { stoppedWords } from './input.ts';
import type { OwnWords } from './session.ts';

/** `2026-12-23 14:05` in that zone. */
export function stamp(at: number, zone: string): string {
  const t = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  return `${t.toPlainDate().toString()} ${t.toPlainTime().toString({ smallestUnit: 'minute' })}`;
}

/** A text cut to so many tokens, its two ends kept. */
export function clipped(text: string, tokens: number): string {
  if (textTokens(text) <= tokens) return text;
  const chars = Math.floor((bytesFor(Math.max(0, tokens - 30)) * text.length) / Buffer.byteLength(text));
  return ends(text, { head: Math.floor(chars * 0.7), tail: Math.floor(chars * 0.3) });
}

/** What the owner typed or spoke in an entry, without what they pasted, quoted or attached. */
const ownIn = (e: Entry): string =>
  e.parts
    .flatMap((p) => (p.kind === 'owner' ? [hands(p).own] : []))
    .filter((s) => s !== '')
    .join('\n');

/**
 * The owner's own words that go with these entries, before those that had gone earlier: newest first, as far as the
 * room goes. The newest is cut when it alone is too long.
 */
export function ownWords(
  entries: readonly Entry[],
  o: { earlier: readonly OwnWords[]; tokens: number; zone: string },
): OwnWords[] {
  const now = entries.flatMap((e): OwnWords[] => {
    const text = ownIn(e);
    return text === '' ? [] : [{ at: e.at ?? 0, text, ...(e.stopped === true ? { stopped: true } : {}) }];
  });
  const found: OwnWords[] = [];
  let left = o.tokens;
  for (const w of [...now.reverse(), ...o.earlier]) {
    const size = textTokens(`${wordsLine(w, o.zone)}\n`);
    if (size > left) {
      if (found.length === 0) found.push({ ...w, text: clipped(w.text, Math.max(0, left - LINE_TOKENS)) });
      break;
    }
    left -= size;
    found.push(w);
  }
  return found;
}
/** What the date and the mark before a text may take. */
const LINE_TOKENS = 20;
export const wordsLine = ({ at, text, stopped }: OwnWords, zone: string): string =>
  `- ${stamp(at, zone)}${stopped === true ? ' (stopped later)' : ''}: ${text}`;

const LINE_CHARS = 200;
const oneLine = (s: string): string => headOf(s.replace(/\s+/g, ' ').trim(), LINE_CHARS);

/** The lines that code writes when no model does (rules 31 and 35): what was said, then one for each tool call. */
export function plainNotes(entries: readonly Entry[], o: { now: number; zone: string }): Notes {
  const line = (at: number | undefined, text: string): string => `- ${stamp(at ?? o.now, o.zone)}: ${text}`;
  const failed = new Map(
    entries.flatMap((e) =>
      e.parts.flatMap(({ block: b }) => (b.type === 'tool_result' ? [[b.callId, b.isError] as const] : [])),
    ),
  );
  const said = entries.flatMap((e): string[] => {
    const own = [ownIn(e), ...textsOf(e, 'file')].filter((s) => s !== '').join(' ');
    const strange = e.parts
      .flatMap((p) => (p.kind === 'owner' ? [hands(p).strange] : []))
      .join(' ')
      .trim();
    const before = stoppedWords(e);
    const answer = plainText(e.parts.flatMap((p) => (p.kind === 'bot' ? [p.block] : []))).trim();
    const wrote = e.stopped === true ? 'the owner wrote, and stopped it later' : 'the owner wrote';
    return [
      ...before.map((s) => `stopped by the owner before it was read: ${oneLine(s)}`),
      ...textsOf(e, 'task').map((s) => `was asked by a program: ${oneLine(s)}`),
      ...(own === '' ? [] : [`${wrote}: ${oneLine(own)}`]),
      ...(strange === '' ? [] : [`the owner pasted words of somebody else: ${oneLine(strange)}`]),
      ...(answer === '' ? [] : [`answered: ${oneLine(answer)}`]),
    ].map((s) => line(e.at, s));
  });
  const calls = entries.flatMap((e) =>
    e.parts.flatMap(({ block: b }) => {
      if (b.type !== 'tool_call') return [];
      const { name, operation } = targetOf(b.name, b.args);
      const how = failed.get(b.id);
      const end = how === undefined ? 'no result' : how ? 'failed' : 'done';
      return [line(e.at, `used ${name}.${operation}: ${end}`)];
    }),
  );
  // What another hand wrote is no goal of the owner's, and neither is what they stopped.
  const goal = entries.findLast((e) => e.stopped !== true && has(e, 'owner') && ownIn(e) !== '');
  return notesOf({
    Goal: goal === undefined ? [] : [line(goal.at, oneLine(ownIn(goal)))],
    Done: [...said, ...calls],
    'Not verified': [
      line(
        o.now,
        'code wrote these notes from the record, without a model. Read the source before you rely on a line.',
      ),
    ],
  });
}

/** As many whole lines from the start as the room takes. */
export function firstLines(text: string, tokens: number): string {
  if (textTokens(text) <= tokens) return text;
  let left = bytesFor(tokens);
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    left -= Buffer.byteLength(line) + 1;
    if (left < 0) break;
    lines.push(line);
  }
  return lines.join('\n');
}
