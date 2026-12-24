import { bytesFor, textTokens } from '../prompt/estimate.ts';
import { ends, headOf } from '../tools/cut.ts';
import { targetOf } from '../tools/outcome.ts';
import { type Entry, type Hand, WROTE, saidIn } from './history.ts';
import { type Notes, notesOf } from './log.ts';
import { answeredWords, stoppedWords } from './input.ts';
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
  saidIn(e.parts)
    .flatMap((s) => (s.by === 'owner' ? [s.text] : []))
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
    const words = saidIn(e.parts);
    const by = (hand: Hand, head: string): string[] => {
      const text = words.flatMap((s) => (s.by === hand ? [s.text.trim()] : [])).join(' ');
      return text === '' ? [] : [`${head}: ${oneLine(text)}`];
    };
    const later = e.stopped === true ? ', and stopped it later' : '';
    return [
      ...stoppedWords(e).map((s) => `stopped by the owner before it was read: ${oneLine(s)}`),
      ...by('task', WROTE.task),
      ...by('owner', `${WROTE.owner}${later}`),
      ...(['pasted', 'attached', 'described'] as const).flatMap((hand) => by(hand, WROTE[hand])),
      ...answeredWords(e).map((s) => `code answered, without a model: ${oneLine(s)}`),
      ...by('bot', 'answered'),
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
  const goal = entries.findLast((e) => e.stopped !== true && ownIn(e) !== '');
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

/**
 * The first and the last of these pieces that have room together, by their places. Each stays whole or goes, as one that
 * is cut in the middle could lose the words that say whose it is.
 */
export function bothEnds(pieces: readonly string[], tokens: number): number[] {
  const sizes = pieces.map((s) => textTokens(`${s}\n`));
  if (sizes.reduce((n, k) => n + k, 0) <= tokens) return [...pieces.keys()];
  const take = (places: number[], room: number): number[] => {
    let left = room;
    const end = places.findIndex((i) => (left -= sizes[i] ?? 0) < 0);
    return end < 0 ? places : places.slice(0, end);
  };
  const last = take([...pieces.keys()].reverse(), Math.floor(tokens * 0.3));
  const used = last.reduce((n, i) => n + (sizes[i] ?? 0), 0);
  const first = take([...pieces.keys()].slice(0, pieces.length - last.length), tokens - used);
  return [...first, ...last.reverse()];
}

/** A digest that is too long: whole lines of both ends. One that is too long alone keeps its start, which says whose it is. */
export function shorter(text: string, tokens: number): string {
  if (textTokens(text) <= tokens) return text;
  const most = bytesFor(Math.floor(tokens / 4));
  const lines = text
    .split('\n')
    .map((l) =>
      Buffer.byteLength(l) <= most
        ? l
        : `${headOf(l, Math.floor((most * l.length) / Buffer.byteLength(l)))} …`,
    );
  return bothEnds(lines, tokens)
    .map((i) => lines[i])
    .join('\n');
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
