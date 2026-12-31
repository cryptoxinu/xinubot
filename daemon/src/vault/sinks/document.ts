import { basename } from 'node:path';
import type { DocumentPlace } from '@xinu/proto';
import type { DocumentWork } from '../../documents/module.ts';
import type { Change } from '../../documents/work.ts';
import { XinuError } from '../../errors.ts';
import { insideQuotes } from '../../policy/outside-name.ts';
import { NONE } from '../../tools/labels.ts';
import { quieted } from '../../tools/files/quiet.ts';
import { isDigest } from '../../tools/files/read.ts';
import type { ToolContext } from '../../tools/types.ts';
import { typeByEnding } from '../../find/kinds.ts';
import { VAULT_FILES } from '../files-switch.ts';
import type { KeepsFiles } from '../keep-file.ts';
import type { Lending } from '../use/give.ts';

export interface DocumentArgs {
  path: string;
  /** Where each value goes: the name of a field of a form, a mark such as {{passport}}, or a cell such as Sheet1!B4. */
  into: { field?: string; at: string }[];
}
export type Into = { field: string; at: string }[];

/** What the owner sent lies in the workspace with the first signs of its digest, and they know it without them. */
function ownName(path: string): string {
  const name = basename(path);
  return /(?:^|\/)in\/[^/]+$/.test(path) ? name.replace(/-[0-9a-f]{6}(?=\.[^.]+$)/, '') : name;
}

/** "Always" is for files of this name. What comes of it stays in the vault, so another one of that name gets nothing out. */
export function documentPlace({ path }: DocumentArgs): DocumentPlace {
  if (!VAULT_FILES.open) throw new XinuError('unsupported', 'the vault fills in no files in this build yet');
  if (isDigest(path))
    throw new XinuError('invalid_argument', 'name the file by its path, such as in/form.pdf');
  const name = ownName(path);
  if (!CHANGES.some(([ending]) => ending.test(name)))
    throw new XinuError(
      'unsupported',
      'a value goes into a PDF form, a Word file, a deck, a workbook or a table with commas',
    );
  return { kind: 'document', name };
}

type Values = ReadonlyMap<string, string>;
const CELL = /^(.{1,200})!([A-Za-z]{1,3}[0-9]{1,7})$/;
function cells(values: Values): Change {
  const changes = [...values].map(([at, value]) => {
    const [, sheet, ref] = CELL.exec(at) ?? [];
    if (sheet === undefined || ref === undefined)
      throw new XinuError('invalid_argument', 'name a cell with its sheet, such as Sheet1!B4');
    return { op: 'set' as const, sheet, cells: [{ ref: ref.toUpperCase(), value }] };
  });
  return { op: 'cells', changes, formulasAsText: true };
}
const CHANGES: readonly [RegExp, (values: Values) => Change][] = [
  [/\.pdf$/i, (values) => ({ op: 'fill', fields: Object.fromEntries(values) })],
  [
    /\.(?:docx|pptx)$/i,
    // The card names each mark, so no mark of a change stands around the value.
    (values) => ({ op: 'text', change: { fill: Object.fromEntries(values) }, isUntracked: true }),
  ],
  [/\.(?:xlsx|xlsm|csv|tsv)$/i, cells],
];

export interface ReadyDocument {
  payload: Uint8Array;
  work: Lending['work'];
}

/** The file as it is now, with what the owner reads. `standIn`: of the item. */
export async function readyDocument(
  p: { work: () => Pick<DocumentWork, 'bytesOf' | 'filled'>; keeps: () => KeepsFiles },
  { path }: DocumentArgs,
  into: Into,
  standIn: string,
  ctx: ToolContext,
): Promise<ReadyDocument> {
  const file = await p.work().bytesOf(path, ctx);
  const called = ownName(path);
  const makes = CHANGES.find(([ending]) => ending.test(file.name))?.[1] ?? cells;
  // Whatever is wrong with the places is said before the owner is asked.
  makes(new Map(into.map(({ at }) => [at, ''])));
  const lines = [
    `Into a copy of: ${insideQuotes(called)}`,
    ...into.map(({ field, at }) => `${field} of ${standIn} goes to: ${insideQuotes(at)}`),
    'The copy is kept in the vault. The file itself stays as it is.',
    `This very file: ${file.tag}`,
  ];
  return {
    payload: new TextEncoder().encode(lines.join('\n')),
    async work(open, sending) {
      const given = await open();
      const values = new Map(into.map(({ field, at }) => [at, given.get(field) ?? '']));
      const filled = await p
        .work()
        .filled(file, makes(values), ctx)
        .catch((e: unknown) => {
          // What the writer says of a value could quote it.
          throw e instanceof XinuError && e.code === 'timeout' ? e : notTaken();
        });
      if (filled === null) throw notTaken();
      let data = filled;
      try {
        data = quieted(called, filled, { isOwn: false }).data;
        const { name, item } = await p.keeps().keep(
          {
            ...{ space: ctx.space, threadId: ctx.threadId, runId: ctx.runId },
            file: { name: called, type: typeByEnding(called), data },
          },
          sending,
        );
        return {
          content: [
            {
              type: 'text',
              text: `The filled copy is in the vault as ${name}, item ${item}. The owner can open it there, and nobody else. To send it, use that item with the field "file" in a \`message\`.`,
            },
          ],
          ...{ origin: 'system', labels: NONE },
        };
      } finally {
        filled.fill(0);
        if (data !== filled) data.fill(0);
      }
    },
  };
}
const notTaken = (): XinuError =>
  new XinuError(
    'invalid_argument',
    'the file did not take it there, and nothing was kept. Read the file first: the part `form` names the fields of a PDF, {{marks}} stand in a Word file, and a cell is named with its sheet. A value can also be too long for its field',
  );
