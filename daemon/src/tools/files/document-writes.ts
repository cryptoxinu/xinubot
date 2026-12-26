import type { Effect, JsonObject } from '@xinu/proto';
import { type DocumentEditor, type EditAsk, type Plan, reachesOut, textsIn } from '../../documents/editor.ts';
import type { NewCell, NewFile } from '../../documents/make/spec.ts';
import { MOST_LINES } from '../../documents/verify.ts';
import type { JSONSchema } from '../../models/types.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { folderSubjects } from './files-write.ts';
import { type FileParts, bytes, facts, provably } from './parts.ts';

/** One operation of a tool that changes a document or makes one. */
export interface WriteOperation {
  schema: JSONSchema;
  /** Null for a file online, which nobody can change yet. The schema has been checked. */
  ask: (args: JsonObject) => EditAsk | null;
}

export function effectOf(editor: DocumentEditor, ask: EditAsk | null, ctx: ToolContext): Effect {
  if (ask === null) return 'read';
  try {
    return editor.isOutside(ask, ctx) ? 'external_effect' : 'internal_write';
  } catch {
    return 'external_effect'; // the facts say what is wrong with it, and nobody is asked
  }
}

export async function writeFacts(
  p: { files: FileParts; editor: DocumentEditor },
  ask: EditAsk,
  ctx: ToolContext,
): Promise<ActionFacts> {
  const plan = await p.editor.plan(ask, ctx);
  const { at, old, tag, isPlain, keeps, starts } = plan;
  const isKept = keeps && at.folderId !== undefined;
  const folder = p.files.folders.list(ctx.space).find((f) => f.id === at.folderId);
  const target: JsonObject = {
    ...{ path: at.real, folderId: at.folderId ?? '' },
    relPath: folder === undefined ? at.real : at.real.slice(folder.path.length + 1),
    ...{ oldSha256: old?.sha256 ?? null, newSha256: tag, keepsEarlier: isKept, plain: isPlain },
  };
  return {
    ...{ risks: [], account: null, machine: 'host', target, subject: folderSubjects(target)[0] ?? null },
    payload: bytes(wordsOf(plan, ask, keeps)),
    // A file that hands its values on or loads something reaches more than the owner as soon as somebody opens it.
    ...(at.folderId === undefined || reachesOut(plan.told) ? {} : { reach: 'own' as const }),
    ...(isKept ? { keepsEarlier: true } : {}),
    ...(isPlain ? { plain: true } : {}),
    ...(starts === undefined ? {} : { starts }),
  };
}

/** What the owner reads before a change that needs a yes: what goes where, line by line, and what stays old (rule 27). */
function wordsOf({ kind, at, why, lines, told, undoes }: Plan, ask: EditAsk, keeps: boolean): string {
  const list = (key: string, says: string): string[] => {
    const all = told[key];
    return Array.isArray(all) && all.length > 0
      ? ['', says, ...all.map((x) => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`)]
      : [];
  };
  const { counts } = told as { counts?: Record<string, number> };
  const count = counts === undefined ? lines.length : Object.values(counts).reduce((a, b) => a + b, 0);
  const head =
    kind === 'new'
      ? 'Make a new file'
      : kind === 'copy'
        ? 'Write the change as a new file'
        : 'Change this file';
  const addresses = [...new Set(textsIn(ask).flatMap((x) => x.match(ADDRESS) ?? []))];
  const words = [
    `${undoes === undefined ? head : 'Put back the version before the edit'}: ${at.real}`,
    ...(why === undefined ? [] : [`It is not changed in its place: ${why}.`]),
    ...(keeps ? [] : ['There is no room to keep a version for Undo.']),
    ...(lines.length === 0 ? [] : ['']),
    ...lines.slice(0, MOST_LINES).map((l) => {
      const named = [l.row, l.column].filter((x) => x !== undefined).join(', ');
      const after = l.derived === undefined ? shownAs(l.after) : 'worked out anew when the file is opened';
      return `${l.sheet} ${l.ref}${named === '' ? '' : ` (${named})`}: ${shownAs(l.before)} → ${after}`;
    }),
    ...(count > Math.min(lines.length, MOST_LINES)
      ? [`and ${count - Math.min(lines.length, MOST_LINES)} more`]
      : []),
    ...(ask.op === 'make' ? ['', ...contentOf(ask.file)] : []),
    ...(ask.op === 'pages' ? pagesOf(ask) : []),
    ...(ask.op === 'given' ? ask.says : []),
    ...(addresses.length === 0
      ? []
      : ['', 'Addresses in it:', ...addresses.slice(0, 50).map((x) => `- ${shownAs(x)}`)]),
    ...list('notUpdated', 'These show old numbers until the app refreshes them:'),
    ...list('sends', 'When the file is opened, these formulas hand the new values to the outside:'),
    ...list('leadsOut', 'When the file is opened, this in it leads outside by itself:'),
    ...list('stale', 'Typed numbers that may not fit any more:'),
    ...list('notes', 'Note:'),
    ...(kind === 'in_place'
      ? ['', 'A program that has the file open may save its own older content over the change later.']
      : []),
  ];
  // A card holds 64 KB. What is cut off is said.
  let size = 0;
  const fits = words.filter((line) => (size += Buffer.byteLength(line) + 1) <= MOST_WORDS);
  return [...fits, ...(fits.length < words.length ? ['… and more, which does not fit here'] : [])].join('\n');
}
const MOST_WORDS = 48_000;
const MOST_OF_A_VALUE = 300;
const ADDRESS = /\b(?:https?:\/\/|www\.)[^\s"'<>)\]]+/gi;
const cut = (text: string): string =>
  text.length <= MOST_OF_A_VALUE ? text : `${text.slice(0, MOST_OF_A_VALUE)}…`;
const shownAs = (text: string): string => (text === '' ? '(empty)' : cut(text));

const pagesOf = ({ path, keep, add }: Extract<EditAsk, { op: 'pages' }>): string[] => [
  `Pages ${keep ?? 'all'} of ${path}`,
  ...(add === undefined ? [] : [`Pages ${add.pages} of ${add.path}`]),
];

/** The first lines of a new file, in words. */
const MOST_OF_A_FILE = 60;
function contentOf(file: NewFile): string[] {
  const all = ((): string[] => {
    if ('markdown' in file) return file.markdown.split('\n');
    if ('slides' in file)
      return file.slides.flatMap((s) => [
        ...[s.title, ...(s.subtitle === undefined ? [] : [s.subtitle])],
        ...(s.bullets ?? []).map((b) => `- ${b}`),
        ...(s.table ?? []).map((row) => row.join(' | ')),
        ...(s.notes === undefined ? [] : [`Notes: ${s.notes}`]),
      ]);
    return file.sheets.flatMap((s) => [
      `${s.name}: ${s.columns.map((c) => c.name).join(' | ')}`,
      ...s.rows.map((row) => row.map(cellText).join(' | ')),
    ]);
  })();
  const rest = all.length - MOST_OF_A_FILE;
  return [...all.slice(0, MOST_OF_A_FILE).map(cut), ...(rest > 0 ? [`and ${rest} more lines`] : [])];
}
const cellText = (v: NewCell): string => {
  if (v === null) return '';
  if (typeof v !== 'object') return String(v);
  return Object.values(v).join('');
};

type Content = ToolResult['content'];
const PNG = 'image/png';
const notShown = (n: number): string =>
  `The file is written. ${n === 1 ? 'A picture' : `${n} pictures`} of what is unclear in it could not be kept, so tell the owner the place in words.`;
export const writeOnce = (editor: DocumentEditor, ask: EditAsk, ctx: ToolContext): Promise<ToolResult> =>
  provably(ctx, async () => {
    const { answer, path, tag, labels, origin, isSeen, pictures } = await editor.run(ask, ctx);
    const shown: Content = [];
    for (const png of pictures) {
      // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
      const stream = (async function* () {
        yield png;
      })();
      // What a page shows is out of the file, whatever the change was made of.
      const kept = { maxBytes: png.length, mediaType: PNG, origin: 'untrusted', labels } as const;
      try {
        const { sha256: blob } = await ctx.blobs.put(stream, kept);
        shown.push({ type: 'image', blob, mediaType: PNG });
      } catch {
        // The file is there already, so nothing here may say that it is not. The answer says what is missing.
      }
    }
    const missing = pictures.length - shown.length;
    const notes = Array.isArray(answer['notes']) ? answer['notes'] : [];
    const whole = missing === 0 ? answer : { ...answer, notes: [...notes, notShown(missing)] };
    return {
      ...{ origin, labels, content: [...facts(whole), ...shown] },
      receipt: {
        ...{ level: isSeen ? 'read_back' : 'submitted', at: ctx.clock.now() },
        ref: { path, sha256: tag },
      },
    };
  });
