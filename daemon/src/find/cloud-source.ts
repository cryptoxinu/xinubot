import type { LookedLimit } from '@xinu/proto';
import { type CloudFile, type CloudFiles, type CloudQuery, stateIn } from '../connections/files/types.ts';
import { PICKED } from '../connections/files/picked.ts';
import { sourceRef } from '../connections/registry.ts';
import { stateOf } from '../connections/rows.ts';
import type { Account } from '../connections/types.ts';
import type { Store } from '../store/index.ts';
import { type Question, accountSource, accountsOf, asking, labelOf, labelsOf } from './account-source.ts';
import { kindOf } from './kinds.ts';
import type { Asked, Asker, FileKind, FileSource, SourceHit } from './types.ts';
import { sayingOf, wordsIn } from './words.ts';

/** The words that a service takes in one question. */
const MOST_WORDS = 10;

export interface CloudSourceParts {
  store: () => Store;
  isOn: () => Promise<boolean>;
  cloud: () => CloudFiles;
  /** Throws `disk_low` when no file may be kept now. */
  room: () => void;
}

/** The owner's files at Google and Microsoft: one place for each account of the space of this run. */
export const cloudSources = (p: CloudSourceParts, a: Asker): FileSource[] =>
  accountsOf(p.store(), a.space, 'files').map((account) => {
    const what = isPicked(account) ? 'The files you picked in Google Drive' : 'Your cloud files';
    const about = { id: `cloud:${account.id}`, label: labelOf(p.store(), what, account), account };
    return cloudSource(p, about);
  });

/** Of this account the service shows us single files alone, and never says that there are others. */
const isPicked = (a: Account): boolean => stateOf(a).service === PICKED;
const ONLY_PICKED: LookedLimit[] = ['picked_only'];

function cloudSource(
  p: CloudSourceParts,
  about: { id: string; label: string; account: Account },
): FileSource {
  const { account } = about;
  const source = accountSource(about, {
    isOn: p.isOn,
    async search(q, { limit, signal }) {
      const got = await asking(q, async (one) => {
        const { hits, truncated } = await p.cloud().search(account, queryOf(q, one), limit, signal);
        return { hits: hits.map((f) => hitOf(account, f, one, q)), truncated };
      });
      return { ...got, coverage: 'content', ...(isPicked(account) ? { limits: ONLY_PICKED } : {}) };
    },
    async check(ref, signal) {
      const f = await p.cloud().meta(account, ref, signal);
      const { changed } = f.dates;
      return {
        ...{ version: stateIn(f), size: f.size, name: f.name },
        ...(changed > 0 ? { changedAt: changed } : {}),
      };
    },
    fetch(ref, { maxBytes, signal, expected: { version } }) {
      p.room();
      return p
        .cloud()
        .keep(account, ref, { maxBytes, signal, ...(version === undefined ? {} : { expected: version }) });
    },
  });
  return { ...source, onlineOf: (fileId) => ({ account: account.id, fileId }) };
}

const TYPES: Partial<Record<FileKind, string[]>> = {
  ...{ pdf: ['application/pdf'], picture: ['image/'], scan: ['application/pdf', 'image/'] },
};
function queryOf(q: Asked, { words, isNarrow }: Question): CloudQuery {
  const { who, kinds } = q;
  // Of a letter or a sheet there are too many types to name them all, so its kind only counts in the ranking.
  const types = kinds.flatMap((k) => TYPES[k] ?? []);
  const isTyped = kinds.length > 0 && kinds.every((k) => TYPES[k] !== undefined);
  return {
    // A service of files answers no question without a word, and the name of somebody is one that a file can hold.
    words: (words.length === 0 ? sayingOf(who ?? '') : words).slice(0, MOST_WORDS),
    ...(isNarrow && isTyped ? { kinds: [...new Set(types)] } : {}),
    ...(isNarrow && q.from !== undefined ? { from: new Date(q.from).toISOString() } : {}),
    ...(isNarrow && q.until !== undefined ? { to: new Date(q.until).toISOString() } : {}),
    ...(isNarrow && who !== undefined && words.length > 0 ? { who } : {}),
  };
}
function hitOf(account: Account, f: CloudFile, one: Question, q: Asked): SourceHit {
  const { all, some } = wordsIn(q.words, f.name);
  const holds = one.isWhole && q.words.length > 0 && !all;
  const { made, changed } = f.dates;
  return {
    ...{ ref: f.fileId, name: f.name, kind: kindOf(f.mediaType), size: f.size, version: stateIn(f) },
    dates: { ...(made > 0 ? { made } : {}), ...(changed > 0 ? { changed } : {}) },
    matched: [...(some ? (['name'] as const) : []), ...(holds ? (['content'] as const) : [])],
    ...{ holdsAll: holds, labels: labelsOf(account.space, sourceRef(account.id, f.fileId)) },
    ...(f.owner === '' ? {} : { who: f.owner }),
    ...(f.sharedBy === undefined ? {} : { sharedBy: f.sharedBy }),
  };
}
