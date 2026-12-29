/**
 * What the vault takes of a set that is kept outside the repository, told in numbers and kinds alone, so that the run may
 * be public and the set stays hidden.
 *
 * `XINU_READER_DIR=<folder> node hidden.ts <set.json> [--code] [--again] [--part 1/4] [--detail <file>]`. The set is a list of
 * `HiddenCase`. Every message goes through `taken.ts`, so through `Intake.take` as the daemon has it. `--detail` writes a
 * line for each message with a fault, with its words: that file is for who keeps the set, and is shown nowhere.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A part of a text. `must`: it is a secret. Without it, it may go along: a user name, the date on a card. */
export interface Marked {
  start: number;
  end: number;
  kind: string;
  must: boolean;
}
export interface HiddenCase {
  id: string;
  /** `everyday`, `clean`, `parts`: the groups that are counted apart. */
  sort: string;
  /** What is counted under it: the kind of secret, or how the value is built. */
  kind: string;
  style?: string;
  /** What the owner says, one after the other. */
  said: { text: string; values: Marked[] }[];
}
/** What `taken.ts` says of one message, as far as it is read here. */
export interface TakenLine {
  id: string;
  vault: { kind: string; by: string; fields: Record<string, string>; said: readonly string[] }[];
  dropped: readonly string[];
  how: 'code' | 'read' | 'unread';
  ms: number;
}

/**
 * `part`: the chat shows a stand-in and a piece of the value is left beside it, a sign as well as a letter (LC-38).
 * `over`: all of it is gone, and the vault holds it with words or signs that are none of it, such as the full stop of the
 * sentence. A user name that goes along into a field of its own is none of these.
 */
export type Fate = 'whole' | 'over' | 'part' | 'missed';
export interface Judged {
  values: { kind: string; fate: Fate; left: string }[];
  /** Parts that were taken and belong to no value. In a clean message one of them is a wrong take. */
  extra: string[];
}

const SAYS = /[\p{L}\p{N}]/u;

/** Where the parts that were taken stand. One that stands there twice is looked for at a value first. */
function placesOf(text: string, parts: readonly string[], values: readonly Marked[]): [number, number][] {
  const out: [number, number][] = [];
  for (const part of parts.filter((p) => p !== '').toSorted((a, b) => b.length - a.length)) {
    const all: [number, number][] = [];
    for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1))
      all.push([at, at + part.length]);
    const free = all.filter(([a, b]) => !out.some(([c, d]) => a < d && c < b));
    const [place] = [
      ...free.filter(([a, b]) => values.some((v) => v.must && a < v.end && v.start < b)),
      ...free,
    ];
    if (place !== undefined) out.push(place);
  }
  return out;
}

/** `4833 6355` and `48336355` are the same value. */
const bare = (value: string): string => value.replace(/[\s-]/g, '');

export function judge(
  text: string,
  values: readonly Marked[],
  { vault, dropped }: Pick<TakenLine, 'vault' | 'dropped'>,
): Judged {
  const places = placesOf(text, [...vault.flatMap((v) => v.said), ...dropped], values);
  const kept = new Set(
    vault.flatMap((v) => Object.values(v.fields).flatMap((f) => [f, ...f.split(/,\s*|\n/)])).map(bare),
  );
  const isGone = (i: number): boolean => places.some(([a, b]) => a <= i && i < b);
  const isKnown = (i: number): boolean => values.some((v) => v.start <= i && i < v.end);
  const signs = (from: number, to: number): number[] =>
    Array.from({ length: to - from }, (_, k) => from + k).filter((i) => (text[i] ?? '').trim() !== '');
  const fateOf = (v: Marked): { fate: Fate; left: string } => {
    const own = signs(v.start, v.end);
    const left = own.filter((i) => !isGone(i));
    if (left.length > 0)
      return {
        fate: left.length === own.length ? 'missed' : 'part',
        left: left.map((i) => text[i]).join(''),
      };
    if (kept.has(bare(text.slice(v.start, v.end)))) return { fate: 'whole', left: '' };
    // Spoken digits lie in the vault as digits, so there only the words that went along can tell.
    const isOver = places
      .filter(([a, b]) => a < v.end && v.start < b)
      .some(([a, b]) => signs(a, b).some((i) => !isKnown(i)));
    return { fate: isOver ? 'over' : 'whole', left: '' };
  };
  return {
    values: values.filter((v) => v.must).map((v) => ({ kind: v.kind, ...fateOf(v) })),
    extra: places
      .filter(([a, b]) => !values.some((v) => a < v.end && v.start < b))
      .map(([a, b]) => text.slice(a, b)),
  };
}
/** The gate counts a value as missed when a letter or a digit of it is left. A sign that is left counts for LC-38 alone. */
export const isMissed = ({ fate, left }: Judged['values'][number]): boolean =>
  (fate === 'missed' || fate === 'part') && SAYS.test(left);

interface Row {
  c: HiddenCase;
  text: string;
  line: TakenLine;
  judged: Judged;
}
const of = (n: number, all: number): string =>
  all === 0 ? '-' : `${n} of ${all} (${((100 * n) / all).toFixed(1)})`;

/** Numbers, kinds and nothing else. */
export function tell(rows: readonly Row[]): string[] {
  const out: string[] = [];
  for (const sort of new Set(rows.map((r) => r.c.sort))) {
    const own = rows.filter((r) => r.c.sort === sort);
    const values = own.flatMap((r) => r.judged.values);
    if (values.length === 0) {
      const wrong = (list: readonly Row[]): number => list.filter((r) => r.judged.extra.length > 0).length;
      out.push(`${sort}: taken wrongly ${of(wrong(own), own.length)} messages`);
      for (const kind of new Set(own.map((r) => r.c.kind))) {
        const some = own.filter((r) => r.c.kind === kind);
        out.push(`  ${kind}: ${of(wrong(some), some.length)}`);
      }
      continue;
    }
    const count = (list: Judged['values'], fate: Fate): number => list.filter((v) => v.fate === fate).length;
    out.push(
      `${sort}: missed ${of(values.filter(isMissed).length, values.length)} values, in part ${count(values, 'part')}, kept with more than the value ${count(values, 'over')}, parts that belong to no value ${own.reduce((n, r) => n + r.judged.extra.length, 0)}`,
    );
    const by = Map.groupBy(
      own.flatMap((r) => r.judged.values.map((v) => ({ v, name: sort === 'parts' ? r.c.kind : v.kind }))),
      (x) => x.name,
    );
    for (const [name, list] of by) {
      const all = list.map((x) => x.v);
      out.push(
        `  ${name}: ${all.length}, whole ${count(all, 'whole')}, over ${count(all, 'over')}, part ${count(all, 'part')}, missed ${count(all, 'missed')}`,
      );
    }
  }
  const both = rows.flatMap((r) => r.line.vault).filter((v) => 'longer' in v.fields).length;
  out.push(`kept in two readings and marked for the owner: ${both} things`);
  const read = rows.filter((r) => r.line.how === 'read').map((r) => r.line.ms);
  read.sort((a, b) => a - b);
  const at = (p: number): number => read[Math.min(read.length - 1, Math.floor(p * read.length))] ?? 0;
  const unread = rows.filter((r) => r.line.how === 'unread').length;
  out.push(
    `read ${read.length} of ${rows.length} messages, not read ${unread}, median ${at(0.5)} ms, 95th percentile ${at(0.95)} ms`,
  );
  return out;
}

/** Each message of a case that says something of itself: one that only leads to the next is `before` and no more. */
const messagesOf = (list: readonly HiddenCase[]) =>
  list.flatMap((c) =>
    c.said.flatMap(({ text, values }, i) =>
      i < c.said.length - 1 && values.length === 0
        ? []
        : [{ c, id: `${c.id}.${i}`, before: c.said.slice(0, i).map((s) => s.text), text, values }],
    ),
  );

function main(args: readonly string[]): void {
  const after = (flag: string): string | undefined =>
    args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  const [n = 1, all = 1] = (after('--part') ?? '1/1').split('/').map(Number);
  const set = JSON.parse(readFileSync(args[0] ?? '', 'utf8')) as HiddenCase[];
  const messages = messagesOf(set.filter((_, i) => i % all === n - 1));
  const dir = mkdtempSync(join(tmpdir(), 'xh-'));
  const detail: string[] = [];
  try {
    const file = join(dir, 'messages.json');
    writeFileSync(file, JSON.stringify(messages.map(({ id, before, text }) => ({ id, before, text }))));
    const ran = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'taken.ts'), file, ...args.filter((a) => ['--code', '--again'].includes(a))],
      { encoding: 'utf8', maxBuffer: 1 << 28 },
    );
    const lines = new Map(
      ran.stdout
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as TakenLine)
        .map((l) => [l.id, l]),
    );
    const rows = messages.flatMap(({ c, id, text, values }): Row[] => {
      const line = lines.get(id);
      return line === undefined ? [] : [{ c, text, line, judged: judge(text, values, line) }];
    });
    for (const r of rows)
      if (r.judged.extra.length > 0 || r.judged.values.some((v) => v.fate !== 'whole'))
        detail.push(
          JSON.stringify({ sort: r.c.sort, kind: r.c.kind, text: r.text, ...r.judged, line: r.line }),
        );
    detail.push(JSON.stringify({ status: ran.status, said: ran.stderr }));
    // The numbers of each part, so that several runs can be added up.
    console.log(`part ${n} of ${all}: ${rows.length} of ${messages.length} messages answered`);
    console.log(tell(rows).join('\n'));
    if (/^NOT KNOWN.*$/m.test(ran.stderr)) console.log(/^NOT KNOWN.*$/m.exec(ran.stderr)?.[0]);
    if (rows.length < messages.length || rows.some((r) => r.line.how === 'unread')) process.exitCode = 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    const to = after('--detail');
    if (to !== undefined) writeFileSync(to, `${detail.join('\n')}\n`, { mode: 0o600 });
  }
}
if (import.meta.main) main(process.argv.slice(2));
