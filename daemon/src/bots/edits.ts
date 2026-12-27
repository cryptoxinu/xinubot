import type { FileEditAnswer, Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import { readBot, withRights } from './bot-file.ts';
import { findChange } from './home-log.ts';
import { botOf, kindOf, requirePath, spaceOf } from './home-paths.ts';
import type { HomeChange, HomeFile, HomeRepo } from './home-repo.ts';
import { requireOwnName } from './like-names.ts';
import { changePicture } from './picture-refs.ts';
import { itemsBetween, rightAt } from './rights.ts';
import type { Roster } from './roster.ts';
import { providersOf, readProviders } from './space-files.ts';

export interface EditParts {
  home: () => HomeRepo;
  blobs: () => BlobStore;
  clock: Clock;
  roster: Roster;
  policy: () => Pick<PolicyChanges, 'stage'>;
}
type Item = { kind: string; key: string; value: Json };
/** What of a change of files holds at once, and what waits for the owner's signature. */
interface Sorted {
  files: HomeFile[];
  items: Item[];
}

const refuse = (message: string, path: string): never => {
  throw new XinuError('invalid_argument', message, { field: 'path', path });
};

/**
 * The one way by which files change that the owner edits, takes from a proposal or takes back. Whatever gives a bot more,
 * and every entry of a provider, is split off and staged as any change of the policy is (rule 12).
 */
export class Edits {
  readonly #o: EditParts;

  constructor(o: EditParts) {
    this.#o = o;
  }

  /** `baseCommit` must be the last commit that touched the file; the answer to an older one is the text of now. */
  requireBase(r: Reader, path: string, baseCommit: string): void {
    const last = this.#o.home().lastChange(r, path);
    if (last === null || last.commit === baseCommit || findChange(r, baseCommit)?.commit === last.commit)
      return;
    const text = this.#o.home().view(r)?.read(path) ?? null;
    throw new XinuError('conflict', 'the file has changed since', { path, commit: last.commit, text });
  }

  /** Throws for a change that nobody makes by writing a file. */
  sort(r: Reader, files: readonly HomeFile[]): Sorted {
    const view = this.#o.home().view(r);
    const sorted: Sorted = { files: [], items: [] };
    for (const { path, text } of files) {
      const kind = requirePath(path);
      const slug = botOf(path);
      if (slug !== null && this.#o.roster.find(r, slug) === null)
        throw new XinuError('not_found', 'there is no such bot', { bot: slug });
      if (kind === 'accounts') refuse('accounts are added and removed in the app', path);
      if (kind === 'providers') {
        if (text === null) refuse('this copy is not removed', path);
        else sorted.items.push(...entriesBetween(r, spaceOf(path) ?? '', text));
      } else if (kind === 'bot' && slug !== null) {
        if (text === null) return refuse('a bot is removed as a whole', path);
        const { rights, file } = this.#o.roster.find(r, slug) ?? refuse('there is no such bot', path);
        const wanted = readBot(text);
        const archived = file?.archived ?? false;
        if (wanted.file.archived !== archived)
          throw new XinuError('invalid_argument', 'a bot is put away and brought back by its own button', {
            field: 'archived',
          });
        // Also when it was free as the new name was proposed: another bot may have got it since.
        if (wanted.file.name !== file?.name) requireOwnName(r, this.#o.roster, slug, wanted.file.name);
        sorted.items.push(...itemsBetween(slug, rights, wanted.says));
        const kept = withRights(text, { rights, archived });
        if (kept !== view?.read(path)) sorted.files.push({ path, text: kept });
      } else sorted.files.push({ path, text });
    }
    // The mark of the primary bot moves in one step: giving it to one takes it from the other.
    const isMark = ({ key }: Item): boolean => rightAt(key)?.right === 'primary';
    const moves = sorted.items.some((i) => isMark(i) && i.value === true);
    return moves ? { ...sorted, items: sorted.items.filter((i) => !isMark(i) || i.value === true) } : sorted;
  }

  /** Commits what holds at once and stages the rest. `t` is the transaction of the caller. */
  apply(t: Tx, c: HomeChange & { actor: { kind: 'owner' } }): FileEditAnswer {
    requireSeeded(this.#o.home(), t);
    const { files, items } = this.sort(t, c.files);
    const answer: FileEditAnswer = {};
    if (files.length > 0 || items.length === 0) {
      const all = files.length > 0 ? files : c.files.filter((f) => kindOf(f.path) !== 'providers');
      if (all.length === 0) throw new XinuError('conflict', 'nothing would change', { reason: 'unchanged' });
      const home = this.#o.home();
      const { commit, changeId, paths } = home.commitIn(t, { ...c, files: all });
      // Undo can restore a digest after its bytes expired. Saving it again makes no Git change,
      // so the usual commit hook cannot claim the new preview or notify the other devices.
      if (paths.length === 0 && c.verb === 'edit' && c.proposalId === undefined) {
        for (const { path } of all) {
          const slug = botOf(path);
          if (slug === null || kindOf(path) !== 'bot') continue;
          const at = this.#o.clock.now();
          if (changePicture(t, this.#o.blobs(), home, c, { slug, path, commit: null, at }))
            t.append({ type: 'bot.changed', payload: { bot: slug, path, commit } });
        }
      }
      Object.assign(answer, { commit, changeId });
    }
    if (items.length > 0) answer.pendingId = this.#o.policy().stage(t, items, c.actor.deviceId).pendingId;
    return answer;
  }
}

/** The first commit holds what everything else builds on, so for a moment after the very first start nothing changes. */
export function requireSeeded(home: HomeRepo, r: Reader): void {
  if (home.view(r) === null)
    throw new XinuError('conflict', 'the first files are being made', { reason: 'starting' });
}

/** Rows of the policy for each entry that the text adds, changes or leaves out. */
function entriesBetween(r: Reader, space: string, text: string): Sorted['items'] {
  const now = new Map(providersOf(r, space).map((e) => [e.slug, JSON.stringify(sorted(e.value))]));
  const wanted = readProviders(text);
  const item = (slug: string, value: Json) => ({ kind: 'provider_entry', key: `${space}/${slug}`, value });
  const gone = [...now.keys()].filter((slug) => !wanted.some((w) => w.slug === slug));
  return [
    ...wanted
      .filter((w) => now.get(w.slug) !== JSON.stringify(sorted(w.value)))
      .map((w) => item(w.slug, w.value)),
    ...gone.map((slug) => item(slug, null)),
  ];
}
const sorted = (v: Json): Json =>
  typeof v !== 'object' || v === null
    ? v
    : Array.isArray(v)
      ? v.map(sorted)
      : Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, sorted(x)]),
        );
