import { existsSync, lstatSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { Labels } from '@xinu/proto';
import type { Resolved } from '../paths/guard.ts';
import { folded } from '../paths/sensitive.ts';
import type { ToolContext } from '../types.ts';
import { addsOnlyGiven } from './given-addresses.ts';
import { WITHOUT_MODES } from './local-volume.ts';
import type { FileParts } from './parts.ts';
import { isBesideBuild, isPlainDocument, isPlainPlace } from './plain-document.ts';

/** Documents that hold no program, written by code of ours alone. One with macros is always asked about. */
const KINDS = new Set(['.xlsx', '.docx', '.pptx', '.pdf']);
const TABLES = new Set(['.csv', '.tsv']);
const ANY_EXECUTE = 0o111;

/** Whether the place of a file in a folder of the owner lets it be put back as it was, tags and rules with it. */
export async function isWholeThere(p: FileParts, real: string): Promise<{ isExecutable: boolean } | null> {
  const isSimple = WITHOUT_MODES.has((await p.diskOf(real).catch(() => null)) ?? '');
  // On such a disk tags and rules lie in a file beside it, and they cannot go along in one step.
  if (isSimple && existsSync(join(dirname(real), `._${basename(real)}`))) return null;
  const mode = isSimple ? 0 : (lstatSync(real, { throwIfNoEntry: false })?.mode ?? 0);
  return { isExecutable: (mode & ANY_EXECUTE) !== 0 };
}

/**
 * Whether a document of ours may be written in a folder of the owner without a question (L42a rule 7, L45 rule 22).
 * `texts`: all that the change brings into it. Whoever asks has made sure that the version before is kept.
 */
export async function mayStayUnasked(
  p: FileParts,
  d: {
    at: Resolved;
    old: { data: Uint8Array } | null;
    next: Uint8Array;
    labels: Labels;
    texts: readonly string[];
  },
  ctx: Pick<ToolContext, 'threadId' | 'space'>,
): Promise<boolean> {
  const { at, old, next, labels } = d;
  const whole = folded(at.real);
  const kind = extname(whole);
  const isOpen = p.folders.list(ctx.space).some((f) => f.id === at.folderId);
  const there = await isWholeThere(p, at.real);
  if (at.zone !== 'folder_write' || !isOpen || there === null || there.isExecutable) return false;
  if (TABLES.has(kind)) {
    const before = old === null ? null : { data: old.data, isExecutable: false };
    const besideBuild = isBesideBuild(at.real);
    if (!isPlainDocument({ path: at.real, before, next, untrusted: labels.untrusted, besideBuild }))
      return false;
  } else if (!KINDS.has(kind) || !isPlainPlace(whole, kind)) return false;
  if (!labels.untrusted || !labels.private) return true;
  // Words of the owner can hide in an address that somebody else made the bot put together.
  const given = await p.addresses(ctx.threadId);
  return d.texts.every((text) => addsOnlyGiven('', text, { given, isTable: false }));
}
