/**
 * Q4 and Q5: the three sets of `evals/vault-intake/`, given to a reader once, and every figure worked out from its
 * answers. Nothing of the sets, the rules or the question to the model is changed; the question is read from
 * `run-reader.ts` itself.
 *
 * `node sets.ts asks > asks.jsonl`       one line for each message, for `reader` or `local.ts`
 * `node sets.ts score answers.jsonl`     what slips through and what is taken wrongly
 *
 * The scoring runs here and never on the host: the host gets the program and `asks.jsonl` alone.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CHECK_CASES } from '../../evals/vault-intake/corpus-check.ts';
import { CASES, type Case } from '../../evals/vault-intake/corpus.ts';
import { recognise, suspect } from '../../evals/vault-intake/recognise.ts';
import { type Reading, line, score } from '../../evals/vault-intake/score.ts';

const FOLDER = new URL('../../evals/vault-intake/', import.meta.url);

/** The digests of the sets, the rules and the runner at commit 2eaae3f. */
export const DIGESTS: Record<string, string> = JSON.parse(
  readFileSync(new URL('sets.json', import.meta.url), 'utf8'),
);
export const digest = (file: string): string =>
  createHash('sha256')
    .update(readFileSync(new URL(file, FOLDER)))
    .digest('hex');

export function question(): string {
  const source = readFileSync(new URL('run-reader.ts', FOLDER), 'utf8');
  const body = /const HOW = \[\n([\s\S]*?)\n\]\.join\(' '\);/.exec(source)?.[1];
  if (body === undefined) throw new Error('the question is not where it was');
  return [...body.matchAll(/^ {2}'(.*)',$/gm)].map((m) => m[1]).join(' ');
}

export const SETS: Record<string, readonly Case[]> = {
  dev: CASES.filter((c) => c.set === 'dev'),
  held: CASES.filter((c) => c.set === 'held'),
  check: CHECK_CASES,
};

export interface Answer {
  id: string;
  text: string;
  ms: number;
  why?: string | null;
  mb?: number;
}

type Part = Reading['spans'][number];

/**
 * The parts a reader named, found again in the message. `run-reader.ts` takes digits off with the list sign, so that of
 * "- 4471" only "1" is left; here a list sign is a dash, a star or a dot, or a number with a point, and a space.
 */
export function named(message: string, answer: string): Part[] {
  const out: Part[] = [];
  for (const raw of answer.split('\n')) {
    const whole = raw.trim();
    const value = message.includes(whole) ? whole : whole.replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, '');
    if (value === '' || /^none\.?$/i.test(value)) continue;
    const at = message.indexOf(value);
    if (at >= 0) out.push({ start: at, end: at + value.length });
  }
  return out;
}

const percentile = (values: readonly number[], p: number): number => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
};

export function report(answers: ReadonlyMap<string, Answer>): string {
  const out: string[] = [];
  const detail = process.env['DETAIL'] === '1';
  for (const [set, cases] of Object.entries(SETS)) {
    const byText = new Map(cases.map((c) => [c.text, answers.get(`${set}/${c.id}`)]));
    if ([...byText.values()].includes(undefined)) throw new Error(`${set}: a message has no answer`);
    const code = (text: string): Part[] => recognise(text).map(({ start, end }) => ({ start, end }));
    const reader = (text: string): Part[] => named(text, byText.get(text)?.text ?? '');
    const handed = (text: string): boolean => code(text).length > 0 || suspect(text);
    const both = score(cases, (t) => ({
      spans: [...code(t), ...(handed(t) ? reader(t) : [])],
      asked: handed(t),
    }));
    const got = cases.filter((c) => handed(c.text));
    const times = got.map((c) => answers.get(`${set}/${c.id}`)?.ms ?? 0);
    out.push(
      `${set}: ${cases.length} messages`,
      line('  code alone', score(cases)),
      line('  reader alone, all', score(cases, (t) => ({ spans: reader(t), asked: true }))),
      line('  code, then the reader', both),
      line('  code and reader, all', score(cases, (t) => ({ spans: [...code(t), ...reader(t)], asked: true }))),
      `  handed over ${got.length}; median ${percentile(times, 0.5)} ms, p95 ${percentile(times, 0.95)} ms`,
    );
    if (detail) out.push(`  missed: ${both.missedCases.join(' ')}`, `  false: ${both.falseCases.join(' ')}`);
  }
  const all = [...answers.values()];
  const why = Map.groupBy(
    all.filter((a) => (a.why ?? null) !== null),
    (a) => a.why ?? '',
  );
  out.push(
    `all ${all.length}: median ${percentile(all.map((a) => a.ms), 0.5)} ms, p95 ${percentile(all.map((a) => a.ms), 0.95)} ms, max ${Math.max(...all.map((a) => a.ms))} ms`,
    `no answer: ${[...why].map(([w, list]) => `${w} ${list.length}`).join(', ') || 'none'}`,
    `memory of the asking process, most: ${Math.max(...all.map((a) => a.mb ?? 0))} MB`,
  );
  return out.join('\n');
}

if (import.meta.main) {
  const [verb, file] = process.argv.slice(2);
  if (verb === 'asks') {
    const how = question();
    for (const [set, cases] of Object.entries(SETS))
      for (const c of cases) process.stdout.write(`${JSON.stringify({ id: `${set}/${c.id}`, how, text: c.text })}\n`);
  } else if (verb === 'score' && file !== undefined) {
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    const answers = lines.map((l) => JSON.parse(l) as Answer);
    process.stdout.write(`${report(new Map(answers.map((a) => [a.id, a])))}\n`);
  } else throw new Error('usage: node sets.ts asks | score <answers.jsonl>');
}
