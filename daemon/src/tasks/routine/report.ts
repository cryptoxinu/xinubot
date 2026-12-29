import { plain } from '../../systems/words.ts';
import type { Result, ResultRow } from '../ends/rows.ts';
import { textOf } from '../ends/rows.ts';
import type { TaskJson } from '../schema/types.ts';
import type { Change } from './watch.ts';

const ROWS_SHOWN = 20;
const CHANGES_SHOWN = 20;
const CELL_CHARS = 120;

/** What a place says is shown as it is: it makes no link, no picture and no second row. */
const cell = (s: string): string => {
  const flat = s.replace(/\s+/gu, ' ').trim();
  return plain([...flat].length > CELL_CHARS ? `${[...flat].slice(0, CELL_CHARS).join('')}…` : flat);
};
const more = (n: number, most: number): string[] => (n > most ? ['', `And ${n - most} more.`] : []);

function lineOf(c: Change, label: (source: string) => string): string {
  const row = `${cell(c.row)} (${cell(label(c.source))})`;
  if (c.what === 'new') return `- New: ${row}`;
  if (c.what === 'gone') return `- Gone: ${row}`;
  const [field, was, is] = [
    cell(c.field ?? ''),
    cell(c.was ?? '') || 'nothing',
    cell(c.is ?? '') || 'nothing',
  ];
  const way = c.what === 'other' ? 'is now' : `went ${c.what} to`;
  const left = c.crossed === 'out' ? '. Your rules leave it out now' : '';
  return `- ${row}: ${field} ${way} ${is}, before ${was}${left}`;
}
function tableOf({ rows, fields }: Result, label: (source: string) => string): string[] {
  if (rows.length === 0) return ['Nothing was found.'];
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  const of = (r: ResultRow): string[] => [
    ...[cell(r.id), cell(label(r.source))],
    ...fields.map((f) => cell(textOf(r, f) ?? '')),
  ];
  return [
    line(['What', 'Where', ...fields.map(cell)]),
    line(['---', '---', ...fields.map(() => '---')]),
    ...rows.slice(0, ROWS_SHOWN).map((r) => line(of(r))),
    ...more(rows.length, ROWS_SHOWN),
  ];
}

/** The card of a routine that code did alone. Every word that is not of a place is ours. */
export function reportOf(
  task: Pick<TaskJson, 'title' | 'sources'>,
  o: {
    result: Result;
    /** Of a watch: what changed. Missing: all rows are told. */
    changes?: readonly Change[];
    unchecked?: readonly string[];
    /** What code did by the owner's rules. */
    said: readonly string[];
    open: Readonly<Record<string, string>>;
  },
): string {
  const label = (id: string): string => task.sources.find((s) => s.id === id)?.label ?? id;
  const { changes } = o;
  const body =
    changes === undefined
      ? tableOf(o.result, label)
      : [
          ...changes.slice(0, CHANGES_SHOWN).map((c) => lineOf(c, label)),
          ...more(changes.length, CHANGES_SHOWN),
        ];
  const missed = o.unchecked ?? [];
  const unread = Object.entries(o.open).map(([id, why]) => `- Not checked: ${cell(label(id))}. ${cell(why)}`);
  return [
    `**${cell(task.title)}**`,
    ...(body.length === 0 ? [] : ['', ...body]),
    ...(o.said.length === 0 || changes !== undefined ? [] : ['', `By your rules: ${o.said.join('; ')}.`]),
    ...(missed.length === 0
      ? []
      : [
          '',
          'These rows could not be checked against your limit:',
          ...missed.slice(0, ROWS_SHOWN).map((key) => '- ' + cell(key)),
          ...more(missed.length, ROWS_SHOWN),
        ]),
    ...(unread.length === 0 ? [] : ['', ...unread]),
  ].join('\n');
}
