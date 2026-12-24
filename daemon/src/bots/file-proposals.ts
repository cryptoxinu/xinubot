import type { Origin, ProposalKind } from '@xinu/proto';
import { parseSignedBody, sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { Edits } from './edits.ts';
import { diffOf, merged } from './git/lines.ts';
import { kindOf } from './home-paths.ts';
import type { HomeChange, HomeFile, HomeRepo } from './home-repo.ts';
import type { Accepted, Proposal, ProposalApplier, ProposalDraft } from './proposals.ts';
import { jobOff } from './recipe.ts';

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
}
const changeOf = (p: Pick<Proposal, 'change'>): FilesChange => p.change as unknown as FilesChange;
export const isFromDisk = (p: Pick<Proposal, 'change'>): boolean => changeOf(p).outside === true;
export const filesIn = (p: Pick<Proposal, 'change'>): HomeFile[] => changeOf(p).files;

/** The draft of a change of files. It says nothing yet of who wants it. */
export function draftOfFiles(
  r: Reader,
  home: HomeRepo,
  files: readonly HomeFile[],
  outside?: true,
): Pick<ProposalDraft, 'target' | 'diff' | 'change' | 'same'> {
  const view = home.view(r);
  const change = {
    files: files.map((f) => ({ ...f, base: home.lastChange(r, f.path)?.changeId ?? null })),
    ...(outside === undefined ? {} : { outside }),
  };
  return {
    target: files[0]?.path ?? '',
    diff: files.map((f) => diffOf(f.path, view?.read(f.path) ?? null, f.text)).join(''),
    change: change,
    same: { files: files.map(({ path, text }) => ({ path, text })), outside: outside === true },
  };
}

/** The texts that accepting writes: the proposed ones with what changed in the file since. */
function textsNow(t: Tx, home: HomeRepo, p: Proposal, editedText: string | undefined): HomeFile[] {
  const { files } = changeOf(p);
  if (editedText !== undefined) {
    const [only, ...others] = files;
    if (only === undefined || others.length > 0)
      throw new XinuError('invalid_argument', 'only one file is edited before it is taken', {
        field: 'editedText',
      });
    return [{ path: only.path, text: editedText }];
  }
  return files.map(({ path, text, base }) => {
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
const switchedOff = ({ path, text }: HomeFile): HomeFile =>
  text !== null && kindOf(path) === 'automation' && path.endsWith('/automation.json')
    ? { path, text: jobOff(text, 'bot') }
    : { path, text };

/** Takes the files of a proposal into `home/` in one commit. What gives a bot more is staged and not done. */
export const applierOfFiles = (
  kind: ProposalKind,
  o: { home: () => HomeRepo; edits: Edits },
): ProposalApplier => ({
  kind,
  apply(t, p, accepted) {
    const files = textsNow(t, o.home(), p, accepted.editedText);
    const { commit } = o.edits.apply(t, {
      ...{ verb: 'accept', origin: originOf(p, accepted), proposalId: p.id },
      ...signedText(p, accepted, files),
      actor: { kind: 'owner', deviceId: accepted.deviceId },
      files: kind === 'automation' ? files.map(switchedOff) : files,
    });
    return commit === undefined ? {} : { commit };
  },
});
