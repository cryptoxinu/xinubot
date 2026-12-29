import { existsSync, lstatSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { Labels } from '@xinu/proto';
import type { Resolved } from '../paths/guard.ts';
import { folded } from '../paths/sensitive.ts';
import type { ToolContext } from '../types.ts';
import { addsOnlyGiven } from './given-addresses.ts';
import { WITHOUT_MODES } from './local-volume.ts';
import type { FileParts } from './parts.ts';
import { type Written, isBesideBuild, isPlainDocument, isPlainPlace } from './plain-document.ts';
import { type Starts, startsOf, strictest } from './starts.ts';

/** Documents that hold no program, written by code of ours alone. One with macros is always asked about. */
const KINDS = new Set(['.xlsx', '.docx', '.pptx', '.pdf']);
const TABLES = new Set(['.csv', '.tsv']);
const ANY_EXECUTE = 0o111;

/** Whether the place of a file in a folder of the owner lets it be put back as it was, tags and rules with it. */
async function isWholeThere(p: FileParts, real: string): Promise<{ isExecutable: boolean } | null> {
  const isSimple = WITHOUT_MODES.has((await p.diskOf(real).catch(() => null)) ?? '');
  // On such a disk tags and rules lie in a file beside it, and they cannot go along in one step.
  if (isSimple && existsSync(join(dirname(real), `._${basename(real)}`))) return null;
  const mode = isSimple ? 0 : (lstatSync(real, { throwIfNoEntry: false })?.mode ?? 0);
  return { isExecutable: (mode & ANY_EXECUTE) !== 0 };
}

/** What a document of ours is in its place. */
export interface Judged {
  /** It may be written in a folder of the owner without a question, once the version before is kept (L42a rule 7). */
  isPlain: boolean;
  starts: Starts | undefined;
}

/** `named`: the name that the bot gave it, which can lead there through a link. `texts`: all that the change brings into it. */
export async function judged(
  p: FileParts,
  d: {
    at: Resolved;
    named: string;
    old: { data: Uint8Array } | null;
    next: Uint8Array;
    labels: Labels;
    texts: readonly string[];
  },
  ctx: Pick<ToolContext, 'threadId' | 'space'>,
): Promise<Judged> {
  const { at, old, next, labels } = d;
  const isOpen = p.folders.list(ctx.space).some((f) => f.id === at.folderId);
  const there = await isWholeThere(p, at.real);
  const before = old === null ? null : { data: old.data, isExecutable: there?.isExecutable === true };
  const written = [...new Set([at.real, d.named])].map((path) => ({
    ...{ path, before, next, besideBuild: isBesideBuild(path), untrusted: labels.untrusted },
  }));
  const starts = strictest(written.map(startsOf));
  const isOpened = at.zone === 'folder_write' && isOpen;
  if (!isOpened || there === null || starts === 'itself' || !written.every(isDocument))
    return { isPlain: false, starts };
  // A new file goes again with Undo, and an address in it is one that somebody has to follow.
  if (old === null || !labels.untrusted || !labels.private) return { isPlain: true, starts };
  // Words of the owner can hide in an address that somebody else made the bot put together.
  const given = await p.addresses(ctx.threadId);
  const isPlain = d.texts.every((text) => addsOnlyGiven('', text, { given, isTable: false }));
  // Then it is no longer a document that is only read, for whoever has read something from outside.
  return { isPlain, starts: isPlain ? starts : (starts ?? 'later') };
}

function isDocument(w: Written): boolean {
  const whole = folded(w.path);
  const kind = extname(whole);
  if (TABLES.has(kind)) return isPlainDocument(w);
  return KINDS.has(kind) && w.before?.isExecutable !== true && isPlainPlace(whole, kind);
}
