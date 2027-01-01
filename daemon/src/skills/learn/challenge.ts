import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject, Labels, MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { FOR_ONE_ELSE } from '../../engine/unheard.ts';
import { type OneCall, askOnce } from '../../tasks/teach/one-call.ts';
import type { WriterParts } from '../../tasks/teach/writer.ts';
import { SAID_HEALTH } from '../../tools/labels.ts';

const SYSTEM = readFileSync(join(import.meta.dirname, 'challenge-prompt.md'), 'utf8');
const MS = 60_000;
const MOST_OUTPUT = 300;
/** A longer change is judged by nobody: half of it would pass for the whole. */
export const MOST_CHANGE = 60_000;
const MOST_OF_A_CASE = 1_500;
const MOST_CASES = 12_000;
/** The answer names one of these, and never says it in words: it has read the cases, and what they say stays there. */
const AGAINST = {
  one_case: 'its cases do not show the same thing twice',
  other_cause: 'what went wrong had another cause than the way of working',
  not_owner: 'the reason is the word of somebody else than the owner',
  worse: 'it makes other uses worse, or softens what the owner has said',
  no_difference: 'the example comes out the same without it',
  too_much: 'it holds something private out of the cases, or is longer than what it saves',
  weak: 'there is too little that speaks for it',
} as const;
const OUTPUT: JsonObject = {
  type: 'object',
  properties: {
    keep: { type: 'boolean' },
    against: { type: ['string', 'null'], enum: [...Object.keys(AGAINST), null] },
  },
  required: ['keep', 'against'],
  additionalProperties: false,
};

export interface Doubted {
  of: OneCall;
  /** All of what the owner would get, and never a part of it. */
  change: string;
  reason: string;
  example?: { input: string; expected: string };
  /** Ids of runs and messages, looked at before: they are of this bot, in this space. */
  evidence: readonly string[];
  /** Of the chat and of each case. */
  labels: Labels;
}
export type Verdict = { keep: true } | { keep: false; why: string };
/** Looks for a reason against a change. Without an answer nothing is kept: the loop costs the owner no weak proposal. */
export type Sceptic = (d: Doubted, signal: AbortSignal) => Promise<Verdict>;

export const sceptic =
  (p: WriterParts, read: <T>(fn: (r: Reader) => T) => T): Sceptic =>
  async (d, signal) => {
    if (d.change.length > MOST_CHANGE) return { keep: false, why: 'it is too long to be judged as a whole' };
    const cases = read((r) => casesOf(r, d.evidence));
    const body = [
      part('reason', d.reason),
      part('change', d.change),
      ...(d.example === undefined
        ? []
        : [part('example', `Asked: ${d.example.input}\nRight: ${d.example.expected}`)]),
      part('cases', cases),
    ].join('\n\n');
    const said = await askOnce(
      p,
      d.of,
      { system: SYSTEM, body, output: OUTPUT, labels: d.labels, maxOutputTokens: MOST_OUTPUT, ms: MS },
      signal,
    );
    return verdictIn(said);
  };

/** Nothing in a text can end its part: a mark of ours in it gets another sign, and stays to be read. */
const part = (name: string, text: string): string =>
  `<${name}>\n${text.replace(/<(?=\/?(?:reason|change|example|cases)>)/gi, '‹')}\n</${name}>`;

export function verdictIn(said: string | null): Verdict {
  if (said === null) return { keep: false, why: 'nobody could judge it now' };
  try {
    const { keep, against } = JSON.parse(said) as { keep?: unknown; against?: unknown };
    if (keep === true) return { keep: true };
    if (keep === false) return { keep: false, why: reasonOf(against) };
  } catch {
    // Not of the form that was asked for.
  }
  return { keep: false, why: 'the answer about it could not be read' };
}

const isReason = (v: unknown): v is keyof typeof AGAINST =>
  typeof v === 'string' && Object.hasOwn(AGAINST, v);
const reasonOf = (v: unknown): string => AGAINST[isReason(v) ? v : 'weak'];

/** In SQL: nothing of a number from Apple Health, and nothing that was for one model alone, which never answered (R-736). */
const MAY_BE_READ = `NOT ${SAID_HEALTH('m')} AND NOT ${FOR_ONE_ELSE}`;
/** What was said in a message, or in a run with the names of its calls. */
function casesOf(r: Reader, evidence: readonly string[]): string {
  const message = r.prepare(`SELECT role, blocks FROM messages m WHERE id = ? AND ${MAY_BE_READ}`);
  const ofRun = r.prepare(
    `SELECT role, blocks FROM messages m WHERE run_id = ? AND ${MAY_BE_READ} ORDER BY n LIMIT 20`,
  );
  const steps = r.prepare(
    "SELECT tool, operation, status FROM steps WHERE run_id = ? AND kind = 'tool' ORDER BY n, id LIMIT 40",
  );
  const line = (m: Record<string, unknown>): string => `${String(m['role'])}: ${textOf(String(m['blocks']))}`;
  const all = evidence.map((id) => {
    const one = message.get([id]);
    if (one !== undefined) return `${id}\n${line(one).slice(0, MOST_OF_A_CASE)}`;
    const calls = steps
      .all([id])
      .map((s) => `${String(s['tool'])}.${String(s['operation'])} ${String(s['status'])}`);
    const said = ofRun.all([id]).map(line).join('\n').slice(0, MOST_OF_A_CASE);
    return `${id}\n${said}${calls.length === 0 ? '' : `\ncalls: ${calls.join(', ')}`}`;
  });
  return all.join('\n\n').slice(0, MOST_CASES);
}
const textOf = (blocks: string): string =>
  (JSON.parse(blocks) as MessageBlock[])
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('\n')
    .trim();
