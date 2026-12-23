import type { MessageBlock } from '@xinu/proto';
import { bytesFor, textTokens } from '../prompt/estimate.ts';
import type { Tx } from '../store/index.ts';
import { ends, headOf } from '../tools/cut.ts';
import { ownerContent, plainText } from './input.ts';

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
export function saidIn(r: Reader, threadId: string, from: number): Said[] {
  return r
    .prepare(
      `SELECT role, blocks, run_id, created_at FROM messages
       WHERE thread_id = ? AND created_at >= ? AND role IN ('owner', 'bot') AND run_id IS NOT NULL ORDER BY id`,
    )
    .all([threadId, from])
    .map((m) => ({
      ...{ at: Number(m['created_at']), who: m['role'] === 'owner' ? 'owner' : 'bot' },
      runId: String(m['run_id']),
      text: plainText(ownerContent(JSON.parse(String(m['blocks'])) as MessageBlock[])),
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
 * The notes that code writes when no model does (rules 31 and 35): what the owner said last, each answer and one line
 * for each tool call, newest first until the room is used, and then the notes from before.
 */
export function plainNotes(
  r: Reader,
  o: { threadId: string; from: number; now: number; zone: string; tokens: number; earlier: string },
): string {
  const said = saidIn(r, o.threadId, o.from);
  const calls = r
    .prepare(
      `SELECT s.tool, s.operation, s.status, s.started_at AS at FROM steps s JOIN runs r ON r.id = s.run_id
       WHERE r.thread_id = ? AND s.kind = 'tool' AND s.created_at >= ? ORDER BY s.id`,
    )
    .all([o.threadId, o.from])
    .map((s) => ({
      at: Number(s['at']),
      line: `used ${String(s['tool'])}.${String(s['operation'])}: ${String(s['status'])}`,
    }));
  const goal = said.findLast((m) => m.who === 'owner');
  const head = [
    '## Goal',
    goal === undefined ? '- none is known' : `- ${stamp(goal.at, o.zone)}: ${oneLine(goal.text)}`,
    '',
    '## Done',
  ];
  const tail = [
    '',
    '## Not verified',
    `- ${stamp(o.now, o.zone)}: code wrote these notes from the record, without a model. Read the source before you rely on a line.`,
  ];
  let left = o.tokens - textTokens([...head, ...tail].join('\n')) - 1;
  const done: string[] = [];
  const events = [
    ...calls,
    ...said.map((m) => ({
      at: m.at,
      line: `${m.who === 'owner' ? 'the owner wrote' : 'answered'}: ${oneLine(m.text)}`,
    })),
  ].sort((a, b) => b.at - a.at);
  for (const { at, line } of events) {
    const text = `- ${stamp(at, o.zone)}: ${line}`;
    const size = textTokens(`${text}\n`);
    if (size > left) break;
    left -= size;
    done.push(text);
  }
  const earlier = o.earlier === '' || left < 100 ? [] : ['', '## From before', clipped(o.earlier, left - 20)];
  return [...head, ...(done.length === 0 ? ['- nothing yet'] : done.reverse()), ...earlier, ...tail].join(
    '\n',
  );
}
