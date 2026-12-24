import type { Origin, ProposalKind } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { Edits } from './edits.ts';
import { spacesOfFiles } from './file-spaces.ts';
import { diffOf, merged } from './git/lines.ts';
import { kindOf } from './home-paths.ts';
import type { HomeFile, HomeRepo } from './home-repo.ts';
import type { Accepted, Proposal, ProposalApplier, ProposalDraft } from './proposals.ts';
import { linesOfFiles } from './long-diff.ts';
import { jobOff, skillOff } from './recipe.ts';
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
    same: { files: files.map(({ path, text }) => ({ path, text })), outside: from.outside === true },
  };
}

/** The texts that accepting writes: the proposed ones with what changed in the file since. */
function textsNow(t: Tx, home: HomeRepo, p: Proposal, editedText: string | undefined): HomeFile[] {
  const { files } = changeOf(p);
  if (editedText !== undefined && files.length > 1)
    throw new XinuError('invalid_argument', 'only one file is edited before it is taken', {
      field: 'editedText',
    });
  return files.map(({ path, text: proposed, base }) => {
    const text = editedText ?? proposed;
    const now = home.view(t)?.read(path) ?? null;
    if ((home.lastChange(t, path)?.changeId ?? null) === base) return { path, text };
    const was = base === null ? null : home.sides(t, base).after.read(path);
    const joined = was === null || now === null || text === null ? null : merged(was, now, text);
    if (joined === null)
      throw new XinuError('conflict', 'the file has changed since this was proposed', {
        ...{ reason: 'changed_since', path },
      });
    return { path, text: joined };
  });
}

/** Whose words the file has now. What came from outside stays marked, unless the owner wrote it anew. */
function originOf(p: Proposal, o: Accepted): Origin {
  if (o.editedText !== undefined || isFromDisk(p)) return 'owner';
  return p.tainted ? 'untrusted' : p.origin;
}

/** A skill or an automation that nobody has switched on yet: the lanes that run them (L27, L19a) replace this. */
const switchedOff = ({ path, text }: HomeFile): HomeFile => {
  if (text === null) return { path, text };
  if (path.endsWith('/SKILL.md')) return { path, text: skillOff(text) };
  return kindOf(path) === 'automation' && path.endsWith('/automation.json')
    ? { path, text: jobOff(text, 'bot') }
    : { path, text };
};

/** Takes the files of a proposal into `home/` in one commit. What gives a bot more is staged and not done. */
export const applierOfFiles = (
  kind: ProposalKind,
  o: { home: () => HomeRepo; edits: Edits },
): ProposalApplier => ({
  kind,
  apply(t, p, accepted) {
    const files = textsNow(t, o.home(), p, accepted.editedText);
    const { commit, pendingId } = o.edits.apply(t, {
      ...{ verb: 'accept', origin: originOf(p, accepted), proposalId: p.id },
      actor: { kind: 'owner', deviceId: accepted.deviceId },
      files: kind === 'skill' || kind === 'automation' ? files.map(switchedOff) : files,
    });
    return { ...(commit === undefined ? {} : { commit }), ...(pendingId === undefined ? {} : { pendingId }) };
  },
});
