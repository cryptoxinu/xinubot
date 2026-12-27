import type { Origin, ProposalKind } from '@xinu/proto';
import { parseSignedBody, sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { Edits } from './edits.ts';
import { spacesOfFiles } from './file-spaces.ts';
import { diffOf, merged, wishOf } from './git/lines.ts';
import { botOf, kindOf } from './home-paths.ts';
import type { HomeChange, HomeFile, HomeRepo } from './home-repo.ts';
import { needsKey } from './needs-proposal.ts';
import type { Accepted, Proposal, ProposalApplier, ProposalDraft, ProposalQueue } from './proposals.ts';
import { linesOfFiles } from './long-diff.ts';
import { jobOff } from './recipe.ts';
import type { Roster } from './roster.ts';

/** A new text of one file, and the last change of that file when it was written. */
interface Wanted {
  path: string;
  text: string | null;
  base: string | null;
}
interface FilesChange {
  files: Wanted[];
  /** It was found on the disk, where any program could have written it. */
  outside?: true;
  /** It stood in no file then: from here on this proposal alone holds it. */
  kept?: true;
}
const changeOf = (p: Pick<Proposal, 'change'>): FilesChange => p.change as unknown as FilesChange;
export const isFromDisk = (p: Pick<Proposal, 'change'>): boolean => changeOf(p).outside === true;
export const isKept = (p: Pick<Proposal, 'change'>): boolean => changeOf(p).kept === true;
export const filesIn = (p: Pick<Proposal, 'change'>): HomeFile[] => changeOf(p).files;

/** The draft of a change of files. It says nothing yet of who wants it. */
export function draftOfFiles(
  r: Reader,
  o: { home: HomeRepo; roster: Roster },
  files: readonly HomeFile[],
  from: { outside?: true; kept?: true } = {},
): Pick<ProposalDraft, 'target' | 'diff' | 'short' | 'change' | 'same' | 'spaces'> {
  const { home } = o;
  const view = home.view(r);
  const diffs = files.map((f) => ({
    path: f.path,
    diff: diffOf(f.path, view?.read(f.path) ?? null, f.text),
  }));
  const change = {
    files: files.map((f) => ({ ...f, base: home.lastChange(r, f.path)?.changeId ?? null })),
    ...from,
  };
  return {
    target: files[0]?.path ?? '',
    diff: diffs.map((d) => d.diff).join(''),
    short: linesOfFiles(diffs),
    change: change,
    spaces: spacesOfFiles(r, o, files),
    // The same words on other lines are another wish, and a change elsewhere in the file makes no other one of it.
    same: {
      files: files.map(({ path, text }) => ({ path, ...wishOf(view?.read(path) ?? null, text) })),
      outside: from.outside === true,
    },
  };
}

/** The texts that accepting it would write now. One that no longer fits is left out. */
export function textsStill(r: Reader, home: HomeRepo, p: Proposal): Map<string, string | null> {
  const texts = changeOf(p).files.map((f) => [f.path, textNow(r, home, p, f)] as const);
  return new Map(texts.flatMap(([path, text]) => (text === undefined ? [] : [[path, text] as const])));
}

/**
 * A proposed text with what changed in the file since, null for a file that goes. Undefined when the lines that it
 * touches have changed. What is signed is taken byte for byte, so nothing that came later is joined with it.
 */
function textNow(
  r: Reader,
  home: HomeRepo,
  p: Proposal,
  { path, text, base }: Wanted,
): string | null | undefined {
  if ((home.lastChange(r, path)?.changeId ?? null) === base) return text;
  if (needsKey(p.kind, p.change)) return undefined;
  const now = home.view(r)?.read(path) ?? null;
  const was = base === null ? null : home.sides(r, base).after.read(path);
  return was === null || now === null || text === null ? undefined : (merged(was, now, text) ?? undefined);
}

/**
 * After a change of these files, in its transaction: a proposal that nobody can accept any more, or that is in force by
 * now, waits for nobody. `again`: asks anew for a text that stood in the proposal alone. `but`: the one being accepted.
 */
export function lapseStale(
  t: Tx,
  o: { home: HomeRepo; proposals: ProposalQueue; again: (t: Tx, file: HomeFile) => void },
  paths: readonly string[],
  but: string | undefined,
): void {
  const view = o.home.view(t);
  for (const p of o.proposals.openOn(t, paths)) {
    if (p.id === but) continue;
    const { files } = changeOf(p);
    const texts = files.map((f) => ({ path: f.path, text: textNow(t, o.home, p, f) }));
    const isStale = texts.some((x) => x.text === undefined);
    if (!isStale && texts.some((x) => x.text !== (view?.read(x.path) ?? null))) continue;
    o.proposals.lapse(t, p.id);
    if (isStale && isKept(p)) for (const { path, text } of files) o.again(t, { path, text });
  }
}

/** The texts that accepting writes. */
function textsNow(t: Tx, home: HomeRepo, p: Proposal, editedText: string | undefined): HomeFile[] {
  const { files } = changeOf(p);
  if (editedText !== undefined && files.length > 1)
    throw new XinuError('invalid_argument', 'only one file is edited before it is taken', {
      field: 'editedText',
    });
  return files.map((f) => {
    const text = textNow(t, home, p, editedText === undefined ? f : { ...f, text: editedText });
    if (text === undefined)
      throw new XinuError('conflict', 'the file has changed since this was proposed', {
        ...{ reason: 'changed_since', path: f.path },
      });
    return { path: f.path, text };
  });
}

/** Whose words the file has now. What came from outside stays marked, unless the owner wrote it anew. */
function originOf(p: Proposal, o: Accepted): Origin {
  if (o.editedText !== undefined || isFromDisk(p)) return 'owner';
  // An import says more than "from outside", and counts as little.
  return p.tainted && p.origin !== 'imported' ? 'untrusted' : p.origin;
}

/** The signature on this proposal, when what is written is what it showed and nothing was merged into it. */
function signedText(p: Proposal, o: Accepted, files: readonly HomeFile[]): Pick<HomeChange, 'signed'> {
  if (o.authority === undefined || o.editedText !== undefined) return {};
  const shown = changeOf(p).files;
  if (files.length !== shown.length || files.some((f, i) => f.text !== shown[i]?.text)) return {};
  const { body, keyId, signature } = o.authority;
  const says = parseSignedBody(body, ['proposal']);
  if (says.proposalId !== p.id || says.diffDigest !== sha256Hex(p.diff)) return {};
  return { signed: { body, keyId, signature, diff: p.diff } };
}

/** An automation that nobody has switched on yet: the lane that runs them (L19a) replaces this. */
const switchedOff = ({ path, text }: HomeFile, origin: Origin): HomeFile =>
  text !== null && kindOf(path) === 'automation' && path.endsWith('/automation.json')
    ? { path, text: jobOff(text, origin === 'imported' ? 'imported' : 'bot') }
    : { path, text };

/** What an import brought for its bot waits for that bot (L15, rule 12). */
function requireItsBot(r: Reader, home: HomeRepo, p: Proposal): void {
  const bot = p.origin === 'imported' ? botOf(p.target) : null;
  if (bot !== null && (home.view(r)?.read(`bots/${bot}/BOT.yaml`) ?? null) === null)
    throw new XinuError('conflict', 'the bot that this belongs to is not there yet; take the bot first', {
      ...{ reason: 'bot_first', bot },
    });
}

/** Takes the files of a proposal into `home/` in one commit. What gives a bot more is staged and not done. */
export const applierOfFiles = (
  kind: ProposalKind,
  o: { home: () => HomeRepo; edits: Edits },
): ProposalApplier => ({
  kind,
  apply(t, p, accepted) {
    requireItsBot(t, o.home(), p);
    const files = textsNow(t, o.home(), p, accepted.editedText);
    const { commit, pendingId } = o.edits.apply(t, {
      ...{ verb: 'accept', origin: originOf(p, accepted), proposalId: p.id },
      ...signedText(p, accepted, files),
      actor: { kind: 'owner', deviceId: accepted.deviceId },
      files: kind === 'automation' ? files.map((f) => switchedOff(f, p.origin)) : files,
    });
    return { ...(commit === undefined ? {} : { commit }), ...(pendingId === undefined ? {} : { pendingId }) };
  },
});
