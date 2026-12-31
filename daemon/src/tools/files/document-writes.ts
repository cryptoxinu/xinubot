import type { Effect, JsonObject } from '@xinu/proto';
import { type DocumentEditor, type EditAsk, type Plan, reachesOut, textsIn } from '../../documents/editor.ts';
import type { NewCell, NewFile } from '../../documents/make/spec.ts';
import type { OnlineChange } from '../../documents/online/asks.ts';
import type { DocSource } from '../../documents/reader.ts';
import { takesAway } from '../../documents/takes-away.ts';
import type { JSONSchema } from '../../models/types.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { folderSubjects } from './files-write.ts';
import type { Seen } from './kept.ts';
import { addressesIn, cut, inLines, listed, onCard } from './card-words.ts';
import { ofGuarded } from './guarded.ts';
import { type FileParts, bytes, facts, isUnopened, pathsOf, provably, readable } from './parts.ts';
import { startsItself } from './starts.ts';

/** One operation of a tool that changes a document or makes one. */
export interface WriteOperation {
  schema: JSONSchema;
  /** The schema has been checked. */
  ask: (args: JsonObject) => EditAsk | OnlineChange;
}

export function effectOf(editor: DocumentEditor, ask: EditAsk, ctx: ToolContext): Effect {
  try {
    return editor.isOutside(ask, ctx) || editor.isSignedUnasked(ask, ctx)
      ? 'external_effect'
      : 'internal_write';
  } catch {
    return 'external_effect'; // the facts say what is wrong with it, and nobody is asked
  }
}

export async function writeFacts(
  p: { files: FileParts; editor: DocumentEditor },
  ask: EditAsk,
  ctx: ToolContext,
): Promise<ActionFacts> {
  const at = 'to' in ask ? readable(p.files, ask.to, ctx.runId) : null;
  if (!('to' in ask) || at?.zone !== 'guarded') return plannedFacts(p, ask, ctx);
  const says = (path: string): string =>
    [
      `Make a new file: ${path}`,
      ...(ask.op === 'make' ? contentOf(ask.file) : []),
      ...(ask.op === 'pages' ? pagesOf(ask) : []),
      ...(ask.op === 'fill'
        ? [`From ${nameIn(ask.path)}`, ...Object.entries(ask.fields).map(([k, v]) => `${k}: ${String(v)}`)]
        : []),
      ...(ask.op === 'given' ? ask.says : []),
      ...('signs' in ask && ask.signs === true ? [SIGNS] : []),
    ].join('\n');
  const none = { risks: [], account: null, machine: 'host', subject: null };
  return ofGuarded(
    at,
    {
      ...{ path: ask.to, text: says(ask.to), sheet: says(at.real), isWritten: true },
      facts: {
        ...none,
        ...(startsItself(at.real) ? { starts: 'itself' as const } : {}),
        reach: 'own' as const,
        asksEachTime: true as const,
      },
    },
    () => plannedFacts(p, ask, ctx),
  );
}
async function plannedFacts(
  p: { files: FileParts; editor: DocumentEditor },
  ask: EditAsk,
  ctx: ToolContext,
): Promise<ActionFacts> {
  const plan = await p.editor.plan(ask, ctx);
  const { at, old, tag, keeps, starts } = plan;
  const isUnasked = p.editor.isSignedUnasked(ask, ctx);
  const isPlain = plan.isPlain && !isUnasked;
  const isKept = keeps && at.inWorkspace === undefined && !isUnasked;
  const folder = p.files.folders.list(ctx.space).find((f) => f.id === at.folderId);
  const target: JsonObject = {
    ...{ path: at.real, folderId: at.folderId ?? '' },
    relPath: folder === undefined ? at.real : at.real.slice(folder.path.length + 1),
    ...{ oldSha256: old?.sha256 ?? null, newSha256: tag, keepsEarlier: isKept, plain: isPlain },
  };
  return {
    ...{ risks: [], account: null, machine: 'host', target, subject: folderSubjects(target)[0] ?? null },
    ...{ paths: pathsOf([at]), payload: bytes(wordsOf(plan, ask, keeps)) },
    // A file that hands its values on or loads something reaches more than the owner as soon as somebody opens it.
    ...(at.inWorkspace !== undefined || reachesOut(plan.told) ? {} : { reach: 'own' as const }),
    ...(isUnopened(at) ? { asksEachTime: true as const } : {}),
    ...(isKept ? { keepsEarlier: true } : {}),
    // In the workspace, and in a new file beside the old one, nothing of the owner goes.
    deletes: plan.kind === 'in_place' && at.folderId !== undefined && takesAway(ask, plan.lines),
    ...(isPlain ? { plain: true } : {}),
    ...(starts === undefined ? {} : { starts }),
  };
}

/** What the owner reads before a change that needs a yes: what goes where, line by line, and what stays old (rule 27). */
function wordsOf({ kind, at, why, lines, told, undoes }: Plan, ask: EditAsk, keeps: boolean): string {
  const list = (key: string, says: string): string[] => listed(told[key], says);
  const { counts } = told as { counts?: Record<string, number> };
  const count = counts === undefined ? lines.length : Object.values(counts).reduce((a, b) => a + b, 0);
  const head =
    kind === 'new'
      ? 'Make a new file'
      : kind === 'copy'
        ? 'Write the change as a new file'
        : 'Change this file';
  const first = [
    `${undoes === undefined ? head : 'Put back the version before the edit'}: ${at.real}`,
    ...(why === undefined ? [] : [`It is not changed in its place: ${why}.`]),
    ...(keeps || kind !== 'in_place' ? [] : ['There is no room to keep a version for Undo.']),
  ];
  const what = [
    ...(lines.length === 0 ? [] : ['']),
    ...inLines(lines, count),
    ...(ask.op === 'make' ? ['', ...contentOf(ask.file)] : []),
    ...(ask.op === 'pages' ? pagesOf(ask) : []),
    ...('signs' in ask && ask.signs === true ? ['', SIGNS] : []),
    ...(ask.op === 'given' ? ask.says : []),
  ];
  const warnings = [
    list('sends', 'When the file is opened, these formulas hand the new values to the outside:'),
    list('leadsOut', 'When the file is opened, this in it leads outside by itself:'),
    addressesIn(textsIn(ask)),
    list('notUpdated', 'These show old numbers until the app refreshes them:'),
    list('stale', 'Typed numbers that may not fit any more:'),
    list('notes', 'Note:'),
  ];
  const end =
    kind === 'in_place'
      ? ['', 'A program that has the file open may save its own older content over the change later.']
      : [];
  return onCard({ head: first, what, warnings, end });
}
const SIGNS = 'It signs this for you.';
const pagesOf = ({ path, keep, add }: Extract<EditAsk, { op: 'pages' }>): string[] => [
  `Pages ${keep ?? 'all'} of ${nameIn(path)}`,
  ...(add === undefined ? [] : [`Pages ${add.pages} of ${nameIn(add.path)}`]),
];
const nameIn = (from: DocSource): string =>
  typeof from === 'string' ? from : `the file online with the id or link ${from.fileId}`;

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
/** What stands nowhere any more is not all there, and what nobody could read is looked up. */
const OPEN: Readonly<Record<Seen, JsonObject>> = {
  ...{ written: {}, crossed: { part: true }, unseen: { unseen: true } },
};
export const writeOnce = (editor: DocumentEditor, ask: EditAsk, ctx: ToolContext): Promise<ToolResult> =>
  provably(ctx, async () => {
    const { answer, path, tag, labels, origin, seen, pictures } = await editor.run(ask, ctx);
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
        ...{ level: seen === 'written' ? 'read_back' : 'submitted', at: ctx.clock.now() },
        ref: { path, sha256: tag, ...OPEN[seen] },
      },
    };
  });
