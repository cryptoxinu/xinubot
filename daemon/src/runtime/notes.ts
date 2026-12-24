import type { MessageBlock } from '@xinu/proto';
import { bytesFor, textTokens } from '../prompt/estimate.ts';
import type { Tx } from '../store/index.ts';
import { ends, headOf } from '../tools/cut.ts';
import { messageText } from './input.ts';
import { type Notes, notesOf } from './log.ts';
import type { NoteOf } from './pictures.ts';
import type { Mark } from './session.ts';

type Reader = Pick<Tx, 'prepare'>;

/** `2026-12-23 14:05` in that zone. */
export function stamp(at: number, zone: string): string {
  const t = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  return `${t.toPlainDate().toString()} ${t.toPlainTime().toString({ smallestUnit: 'minute' })}`;
}

export interface Said {
  at: number;
  who: 'owner' | 'bot';
  runId: string;
  text: string;
}
/** What the owner wrote and a run has read, and what the bots answered, oldest first. */
export function saidIn(r: Reader, o: { threadId: string; from: number; noteOf: NoteOf }): Said[] {
  return r
    .prepare(
      `SELECT role, blocks, run_id, created_at FROM messages
       WHERE thread_id = ? AND created_at >= ? AND role IN ('owner', 'bot') AND run_id IS NOT NULL ORDER BY id`,
    )
    .all([o.threadId, o.from])
    .map((m) => ({
      ...{ at: Number(m['created_at']), who: m['role'] === 'owner' ? 'owner' : 'bot' },
      runId: String(m['run_id']),
      text: messageText(JSON.parse(String(m['blocks'])) as MessageBlock[], o.noteOf),
    }));
}

/** A text cut to so many tokens, its two ends kept. */
export function clipped(text: string, tokens: number): string {
  if (textTokens(text) <= tokens) return text;
  const chars = Math.floor((bytesFor(Math.max(0, tokens - 30)) * text.length) / Buffer.byteLength(text));
  return ends(text, { head: Math.floor(chars * 0.7), tail: Math.floor(chars * 0.3) });
}

/** The owner's own messages, word for word and newest first, as far as the room goes. `kept` stand elsewhere already. */
export function ownerWords(
  said: readonly Said[],
  o: { kept: readonly string[]; tokens: number; zone: string },
): string {
  const lines: string[] = [];
  let left = o.tokens;
  for (const m of said.toReversed()) {
    if (m.who !== 'owner' || m.text === '' || o.kept.some((k) => k.includes(m.text))) continue;
    const line = `- ${stamp(m.at, o.zone)}: ${m.text}`;
    const size = textTokens(`${line}\n`);
    if (size > left) {
      if (lines.length === 0) lines.push(clipped(line, left));
      break;
    }
    left -= size;
    lines.push(line);
  }
  return lines.join('\n');
}

const LINE_CHARS = 200;
const oneLine = (s: string): string => headOf(s.replace(/\s+/g, ' ').trim(), LINE_CHARS);

/**
 * The lines that code adds when no model does (rules 31 and 35): what was said, then one for each tool call.
 * `visible` stands beside the notes word for word.
 */
export function plainNotes(
  r: Reader,
  o: {
    threadId: string;
    /** Nothing older belongs to this conversation. */
    since: number;
    from: Mark;
    until: Mark | null;
    now: number;
    zone: string;
    visible: readonly string[];
    noteOf: NoteOf;
  },
): Notes {
  // Within the run at either end only the words tell what is new; a line that stands there already is not added.
  const said = saidIn(r, { ...o, from: o.since }).filter(
    (m) =>
      m.runId >= o.from.run &&
      (o.until === null || m.runId <= o.until.run) &&
      m.text !== '' &&
      !o.visible.some((v) => v.includes(m.text)),
  );
  const calls = r
    .prepare(
      `SELECT s.tool, s.operation, s.status, s.started_at AS at FROM steps s JOIN runs r ON r.id = s.run_id
       WHERE r.thread_id = ? AND s.kind = 'tool' AND s.created_at >= ? AND s.id > ? AND s.id < ? ORDER BY s.id`,
    )
    .all([o.threadId, o.since, o.from.step, o.until?.step ?? '~']);
  const line = (at: number, text: string): string => `- ${stamp(at, o.zone)}: ${text}`;
  const goal = said.findLast((m) => m.who === 'owner');
  return notesOf({
    Goal: goal === undefined ? [] : [line(goal.at, oneLine(goal.text))],
    Done: [
      ...said.map((m) =>
        line(m.at, `${m.who === 'owner' ? 'the owner wrote' : 'answered'}: ${oneLine(m.text)}`),
      ),
      ...calls.map((s) =>
        line(Number(s['at']), `used ${String(s['tool'])}.${String(s['operation'])}: ${String(s['status'])}`),
      ),
    ],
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
