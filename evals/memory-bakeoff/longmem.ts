/**
 * LongMemEval (S, cleaned), the public set with evidence labels, MIT licence. A sample drawn by a fixed seed: one third
 * tunes, two thirds are held out. Every history stays in one store, each under its own scope, as Xinu Bot would keep it.
 */
import { readFileSync } from 'node:fs';
import { Rng } from './rng.ts';

interface Raw {
  question_id: string;
  question_type: string;
  question: string;
  question_date: string;
  answer_session_ids: string[];
  haystack_dates: string[];
  haystack_session_ids: string[];
  haystack_sessions: { role: string; content: string; has_answer?: boolean }[][];
}
export type Unit = 'user' | 'message' | 'round' | 'titled' | 'session';
export interface Chunk {
  /** Index into `asks`: the history it belongs to. */
  owner: number;
  session: string;
  at: string;
  text: string;
  /** The benchmark marks this very turn as evidence. */
  evidence: boolean;
}
export interface Ask {
  id: string;
  type: string;
  text: string;
  date: string;
  split: 'tune' | 'held';
  sessions: string[];
}
const iso = (d: string): string => d.slice(0, 10).replaceAll('/', '-');
const CAP = 1200;

export function loadLongMem(file: string, size: number): { asks: Ask[]; chunks: (u: Unit) => Chunk[] } {
  const raw = (JSON.parse(readFileSync(file, 'utf8')) as Raw[]).filter(
    (r) => !r.question_id.endsWith('_abs'),
  );
  const sample = new Rng(3).shuffle(raw).slice(0, size);
  const asks = sample.map((r, i): Ask => ({
    id: r.question_id,
    type: r.question_type,
    text: r.question,
    date: iso(r.question_date),
    split: i % 3 === 0 ? 'tune' : 'held',
    sessions: r.answer_session_ids,
  }));
  const chunks = (unit: Unit): Chunk[] => {
    const out: Chunk[] = [];
    for (const [owner, r] of sample.entries()) {
      for (const [s, turns] of r.haystack_sessions.entries()) {
        const session = r.haystack_session_ids[s] ?? '';
        const at = iso(r.haystack_dates[s] ?? '');
        const add = (text: string, evidence: boolean): number =>
          out.push({ owner, session, at, text, evidence });
        const title = (turns.find((t) => t.role === 'user')?.content ?? '')
          .replace(/\s+/g, ' ')
          .slice(0, 120);
        if (unit === 'session') {
          add(
            turns
              .filter((t) => t.role === 'user')
              .map((t) => t.content)
              .join('\n')
              .slice(0, 2 * CAP),
            turns.some((t) => t.has_answer === true),
          );
          continue;
        }
        for (const [k, t] of turns.entries()) {
          if (unit === 'message') add(t.content.slice(0, CAP), t.has_answer === true);
          else if (t.role === 'user') {
            const reply = turns[k + 1];
            const answer = reply?.role === 'assistant' ? reply : undefined;
            const mark = t.has_answer === true || (unit !== 'user' && answer?.has_answer === true);
            if (unit === 'user') add(t.content.slice(0, CAP), mark);
            else
              add(
                `${unit === 'titled' ? `[${at} | ${title}] ` : ''}${t.content.slice(0, CAP / 2)}\n${(answer?.content ?? '').slice(0, CAP / 2)}`,
                mark,
              );
          }
        }
      }
    }
    return out;
  };
  return { asks, chunks };
}
