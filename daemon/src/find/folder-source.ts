import { Readable } from 'node:stream';
import { type BigIntStats, constants } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import type { HelperResults, Labels, LookedLimit } from '@xinu/proto';
import { eachOf } from '../connectors/shared/api-reader.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore } from '../store/blobs.ts';
import { type FileParts, labelsOutside, ownIn } from '../tools/files/parts.ts';
import { fromHost, onHost } from '../tools/files/host-folder.ts';
import { walk } from '../tools/files/search.ts';
import { digestOf } from '../tools/files/tree.ts';
import type { Folder } from '../tools/paths/folders.ts';
import { isIn, forRead } from '../tools/paths/guard.ts';
import { openReal } from '../tools/paths/open.ts';
import { folded, isHome, isSensitive, SECRET_FILE } from '../tools/paths/sensitive.ts';
import { without } from '../voices/without.ts';
import { type Question, asking } from './account-source.ts';
import { type FlagsOf, hiddenOf } from './hidden.ts';
import type { Saying } from './index-source.ts';
import { kindOf, typeByEnding } from './kinds.ts';
import { better, changedAt, rankOf } from './rank.ts';
import type { Asked, Asker, Checked, FileKind, FileSource, SourceAnswer, SourceHit } from './types.ts';
import { wordsIn } from './words.ts';

/** What the index of this Mac gives for one question, of which the best are kept. */
const MOST_GIVEN = 200;
/** Its longest answer, and what all questions of one search take together: less than a place has (`MOST_MS`). */
const ASK_MS = 3000;
const ALL_MS = 3500;
/** A folder that the index does not know is looked through once, by its names alone (rule 18). */
const WALK_MS = 2000;
const WALK_ENTRIES = 20_000;
/** What the index and a walk after it take together, still less than a place has. */
const WITH_WALK_MS = 3800;
/** Of so many files the disk is asked, those whose name holds the most first, and of so many of them at once. */
const MOST_LOOKED_AT = 1000;
const LOOKS_AT_ONCE = 16;
/** So many of the best are held against the marks of the Finder with one question. */
const MARKS_AT_ONCE = 50;
/** Where macOS keeps the files of clouds, of which some are a name and nothing else on this disk. */
const IN_CLOUD = /\/Library\/(?:Mobile Documents|CloudStorage)(?:\/|$)/;
/** What programs keep for themselves. */
const QUIET: ReadonlySet<string> = new Set(['node_modules', '__pycache__']);
/** One thing to the owner, with files in it that nobody but its program knows. */
const PACKAGE =
  /\.(?:app|appex|bundle|framework|plugin|kext|pkg|xcodeproj|xcworkspace|xcassets|photoslibrary|photolibrary|musiclibrary|tvlibrary|imovielibrary|fcpbundle|logicx|sparsebundle|backupbundle|vmwarevm|pvm|utm)$/i;
export interface FolderSourceParts {
  clock: Clock;
  files: () => FileParts;
  /** Null while Xinu Host is not there. */
  helper: () => Pick<Helper, 'call'> | null;
  blobs: () => Pick<BlobStore, 'put'>;
  /** What bots have read in documents of this space, and in which of them it stands. */
  saying: (q: Asked) => Promise<Saying[]>;
  /** Only a test gives it. */
  flagsOf?: FlagsOf;
}
/** One file that may be the one, before its folder is asked whether this run may see it. */
interface Candidate {
  real: string;
  kind: FileKind;
  who?: string;
  inText: boolean;
  /** Its place says that name and text together hold all. */
  isWhole: boolean;
  /** Its name holds it in a way that we do not count as a word. */
  isPart: boolean;
}

/** What the index of this Mac gave for one question, and what it said of itself. */
interface Indexed {
  hits: Candidate[];
  truncated: boolean;
  /** Folders in this one that it does not know. */
  uncovered: string[];
  limits: LookedLimit[];
}

/** The folders that the owner opened to the space of this run, one place for each (rules 2 and 18). */
export function folderSources(p: FolderSourceParts, a: Asker): FileSource[] {
  const { folders } = p.files();
  // One search asks the memory once, however many folders there are.
  let said: Promise<Saying[]> | null = null;
  const saying = (q: Asked): Promise<Saying[]> => (said ??= p.saying(q));
  return [
    ...folders.list(a.space).map((f) => folderSource({ ...p, saying }, a, f)),
    // A disk that is not connected, or a folder that was moved: it is named, and not passed over.
    ...folders.away(a.space).map((f) => awaySource(a, f)),
  ];
}
const about = (a: Asker, f: Folder) => ({
  ...{ id: `host:${f.id}`, label: `Your folder ${f.label}`, space: a.space },
  labels: { ...labelsOutside({ folderId: f.id }), spaces: [a.space] } satisfies Labels,
});
const awaySource = (a: Asker, f: Folder): FileSource => ({
  ...about(a, f),
  search: () => Promise.resolve({ hits: [], truncated: false, coverage: 'none', error: 'offline' }),
  check: () => Promise.resolve('gone'),
  fetch: () => Promise.reject(new XinuError('not_found', 'the folder is not there')),
});

function folderSource(p: FolderSourceParts, a: Asker, folder: Folder): FileSource {
  const { clock } = p;
  const mine = about(a, folder);
  const host = () => {
    const helper = p.files().host?.() ?? p.helper();
    if (!helper) throw new XinuError('permission_missing', 'Xinu Host is needed for this file.');
    return helper;
  };
  async function metadata(real: string): Promise<FileFacts | null> {
    if (!folder.hostChoice) {
      const s = await factsOf(real);
      return s?.isFile() ? s : null;
    }
    if (!isOpen(real)) return null;
    const s = await host()
      .call('files.stat', { place: { folderId: folder.hostChoice, relPath: relative(folder.path, real) } })
      .catch(() => null);
    return s?.kind === 'file'
      ? { size: s.size, mtimeMs: s.modifiedAt, version: s.version ?? [s.size, s.modifiedAt].join('-') }
      : null;
  }

  /** Folders in this one that say something else: of another space, closed again, or a place of their own. */
  const innerOnes = (): string[] =>
    p
      .files()
      .folders.layers(a.space)
      .map((l) => l.path)
      .filter((path) => path !== folder.path && isIn(path, folder.path));
  /** What a path says by itself. That it lies in this folder and is open to the run is asked for the few that are left. */
  const isShown = (real: string, inner: readonly string[]): boolean => {
    const parts = relative(folder.path, real).split('/');
    return (
      !parts.some((x) => x.startsWith('.') || QUIET.has(x)) &&
      !parts.slice(0, -1).some((x) => PACKAGE.test(x)) &&
      // The store of a password program is a folder too, and its files have names of their own.
      !real.split('/').some((x) => SECRET_FILE.test(x)) &&
      !inner.some((path) => isIn(real, path)) &&
      !isSensitive(real)
    );
  };
  // For a chosen folder Host checks the Finder flags on the open handles, including each parent.
  const hiddenIn = (files: readonly string[]): Promise<ReadonlySet<string>> =>
    folder.hostChoice ? Promise.resolve(new Set<string>()) : hiddenOf(folder.path, files, p.flagsOf);
  /** The path guard has the last word on each file that is told of. */
  const isOpen = (real: string): boolean => {
    try {
      const at = forRead(p.files().guard, real, a.runId);
      return at.real === real && at.folderId === folder.id;
    } catch {
      return false;
    }
  };

  /** By name and text, through the index of the system. Null: it does not know this folder, or nobody can ask it. */
  async function indexed(
    { words, isWhole, isNarrow }: Question,
    q: Asked,
    until: number,
  ): Promise<Indexed | null> {
    const helper = p.helper();
    if (folder.hostChoice || helper === null) return null;
    const timeoutMs = Math.min(ASK_MS, until - clock.now());
    if (timeoutMs <= 0) return { hits: [], truncated: true, uncovered: [], limits: [] };
    let got: HelperResults['system.file_find'];
    try {
      got = await helper.call('system.file_find', {
        ...{ path: folder.path, words: words.map(singular), limit: MOST_GIVEN, timeoutMs },
        ...(isNarrow && q.from !== undefined ? { from: q.from } : {}),
        ...(isNarrow && q.until !== undefined ? { until: q.until } : {}),
        ...((isNarrow || words.length === 0) && q.who !== undefined ? { who: q.who } : {}),
      });
    } catch (e) {
      // An older Xinu Host cannot do it, and one that has stopped answers nobody. The names are still there to be read.
      if (e instanceof XinuError && e.code !== 'timeout') return null;
      throw e;
    }
    if (!got.covered) return null;
    const hits = got.hits.map((f): Candidate => {
      const name = basename(f.path);
      const { all } = wordsIn(words, name);
      const isPart = !all && words.every((w) => folded(name).includes(folded(singular(w))));
      return {
        ...{ real: f.path, kind: f.textless === true ? 'scan' : kindOf(f.type), isPart, isWhole },
        inText: words.length > 0 && !all && !isPart,
        ...(f.from === undefined ? {} : { who: f.from }),
      };
    });
    const limits: LookedLimit[] = [
      ...(got.scans === true ? (['scans'] as const) : []),
      ...(got.archives === true ? (['archives'] as const) : []),
    ];
    return { hits, truncated: got.truncated, uncovered: got.uncovered ?? [], limits };
  }

  /** The names alone below these folders, read once from the disk. No file is opened for it. */
  async function named(
    q: Asked,
    o: { roots: readonly string[]; inner: readonly string[]; signal: AbortSignal; until: number },
  ): Promise<{ hits: Candidate[]; truncated: boolean; isWithheld: boolean }> {
    const { inner, signal, until } = o;
    const hits: Candidate[] = [];
    let [truncated, isWithheld, isOurs, left] = [false, false, false, WALK_ENTRIES];
    // The walk says of each thing that it leaves out what it is. Those that we have closed are none that the system withholds.
    const mayEnter = (real: string): boolean => {
      left -= 1;
      isOurs = !mayWalk(real, inner);
      return !isOurs;
    };
    const leftOut = (what: string): void => {
      truncated ||= what === 'rest';
      isWithheld ||= what === 'folder' && !isOurs;
      isOurs = false;
    };
    const isLate = (): boolean => clock.now() > until;
    for (const root of o.roots) {
      if (left <= 0 || isLate()) return { hits, truncated: true, isWithheld };
      try {
        const entries = folder.hostChoice
          ? onHost(
              host,
              root,
              { folderId: folder.hostChoice, relPath: relative(folder.path, root) },
              Infinity,
              mayEnter,
              () => leftOut('rest'),
              left,
            )
          : walk(root, { depth: Infinity, most: left, mayEnter, signal, leftOut, isLate });
        for await (const e of entries) {
          signal.throwIfAborted();
          if (e.kind === 'file' && wordsIn(q.words, basename(e.real)).some)
            hits.push({
              ...{ real: e.real, kind: kindOf(typeByEnding(basename(e.real))) },
              ...{ inText: false, isWhole: false, isPart: false },
            });
          if (isLate()) return { hits, truncated: true, isWithheld };
        }
      } catch (e) {
        // Of the opened folder itself its place says that it cannot be read.
        if (signal.aborted || root === folder.path) throw e;
        isWithheld = true;
      }
    }
    return { hits, truncated, isWithheld };
  }
  const mayWalk = (real: string, inner: readonly string[]): boolean =>
    isShown(real, inner) && !(isHome(folder.path) && real === join(folder.path, 'Library'));

  async function search(
    q: Asked,
    { limit, signal }: { limit: number; signal: AbortSignal },
  ): Promise<SourceAnswer> {
    if (folder.hostChoice) {
      await p.files().folders.refresh?.();
      if (!isOpen(folder.path)) return { hits: [], truncated: false, coverage: 'none', error: 'offline' };
    }
    const began = clock.now();
    const until = began + ALL_MS;
    const limits: LookedLimit[] = IN_CLOUD.test(`${folder.path}/`) ? ['not_downloaded'] : [];
    const uncovered = new Set<string>();
    const inner = innerOnes();
    const known = (await p.saying(q)).flatMap((d): Candidate[] => {
      const at = d.place.startsWith(`folder:${folder.id}/`) ? d.place.slice(folder.id.length + 8) : null;
      if (at === null) return [];
      return [
        {
          ...{ real: join(folder.path, at), kind: kindOf(typeByEnding(d.name)) },
          ...{ inText: true, isWhole: false, isPart: false },
        },
      ];
    });
    const found: Candidate[] = [];
    let isCovered = true;
    const got = await asking(q, async (one) => {
      if (!isCovered) return { hits: [], truncated: false };
      const answer = await indexed(one, q, until);
      signal.throwIfAborted();
      if (answer === null) {
        isCovered = false;
        return { hits: [], truncated: false };
      }
      found.push(...answer.hits);
      limits.push(...answer.limits);
      for (const path of answer.uncovered)
        if (path !== folder.path && isIn(path, folder.path) && mayWalk(path, inner)) uncovered.add(path);
      // `asking` only counts them: what is known of each stays here.
      return { hits: answer.hits.map((c) => bare(c.real)), truncated: answer.truncated };
    });
    let { truncated } = got;
    const roots = isCovered ? [...uncovered] : [folder.path];
    if (roots.length > 0) {
      const last = isCovered ? Math.min(clock.now() + WALK_MS, began + WITH_WALK_MS) : clock.now() + WALK_MS;
      const names = await named(q, { roots, inner, signal, until: last });
      truncated = names.truncated || (isCovered && truncated);
      found.push(...names.hits);
      if (isCovered) limits.push('parts_by_name');
      if (names.isWithheld) limits.push('withheld');
    }
    const seen = new Map<string, SourceHit>();
    const all = [...found, ...known].filter((c) => isIn(c.real, folder.path) && isShown(c.real, inner));
    const isNamedWhole = (c: Candidate): boolean => wordsIn(q.words, basename(c.real)).all;
    const isWide = all.length > MOST_LOOKED_AT;
    const first = isWide ? [...all.filter(isNamedWhole), ...all.filter((c) => !isNamedWhole(c))] : all;
    truncated ||= isWide;
    for (const h of await eachOf(first.slice(0, MOST_LOOKED_AT), LOOKS_AT_ONCE, hitOf)) {
      signal.throwIfAborted();
      if (h === null) continue;
      const there = seen.get(h.ref);
      seen.set(h.ref, there === undefined ? h : joined(there, h));
    }
    const now = clock.now();
    const best = [...seen.values()]
      .map((h) => rankOf({ ...h, source }, q, { now, picks: [] }))
      .filter((r) => r.why.some((w) => w === 'name' || w === 'content' || w === 'who'))
      .sort(better);
    const shown: SourceHit[] = [];
    for (let n = 0; n < best.length && shown.length <= limit; n += MARKS_AT_ONCE) {
      const open = best
        .slice(n, n + MARKS_AT_ONCE)
        .map(({ hit }) => ({ h: without(hit, 'source'), real: join(folder.path, hit.ref) }))
        .filter(({ real }) => isOpen(real));
      const hidden = await hiddenIn(open.map(({ real }) => real));
      shown.push(...open.flatMap(({ h, real }) => (hidden.has(real) ? [] : [h])));
      signal.throwIfAborted();
    }
    const [hits, isMore] = [shown.slice(0, limit), shown.length > limit];
    if (hits.some((h) => h.notDownloaded === true)) limits.push('not_downloaded');
    if (hits.some((h) => h.kind === 'scan')) limits.push('scans');
    return {
      ...{ hits, truncated: truncated || isMore, coverage: isCovered ? 'content' : 'names_only' },
      ...(limits.length === 0 ? {} : { limits: [...new Set(limits)] }),
    };

    async function hitOf(c: Candidate): Promise<SourceHit | null> {
      if (signal.aborted) return null;
      const s = await metadata(c.real);
      if (s === null) return null;
      // An index may write an accent in another way than the disk does. What leads elsewhere is a link, and no hit.
      const real = folder.hostChoice ? c.real : await realpath(c.real).catch(() => null);
      if (real === null || folded(real) !== folded(c.real)) return null;
      const [ref, name] = [relative(folder.path, real), basename(real)];
      const { some: isNamed } = wordsIn(q.words, name);
      const where = dirname(ref);
      return {
        ...{ ref, name, kind: c.kind, size: Number(s.size), version: versionOf(s), dates: datesOf(s) },
        matched: [
          ...(isNamed || c.isPart ? (['name'] as const) : []),
          ...(c.inText ? (['content'] as const) : []),
        ],
        ...(c.inText && c.isWhole ? { holdsAll: true } : {}),
        ...(where === '.' ? {} : { folder: where }),
        ...(c.who === undefined ? {} : { who: c.who }),
        // A cloud folder shows a file with its size and keeps nothing of it on the disk.
        ...(isAway(s) ? { notDownloaded: true } : {}),
        place: `folder:${folder.id}/${ref}`,
      };
    }
  }

  /** The file as it is now, under the path of the hit and nothing else: no link, and still open to this run. */
  async function look(ref: string): Promise<{ real: string; s: FileFacts } | 'gone' | 'not_allowed'> {
    if (folder.hostChoice) await p.files().folders.refresh?.();
    const real = join(folder.path, ref);
    if (isAbsolute(ref) || !isIn(real, folder.path) || !isShown(real, innerOnes())) return 'not_allowed';
    const s = await metadata(real);
    if (s === null) return 'gone';
    return isOpen(real) && !(await hiddenIn([real])).has(real) ? { real, s } : 'not_allowed';
  }

  const source: FileSource = {
    ...mine,
    search,
    async check(ref): Promise<Checked | 'gone' | 'not_allowed'> {
      const at = await look(ref);
      if (typeof at === 'string') return at;
      const { s } = at;
      return {
        ...{ version: versionOf(s), size: Number(s.size), name: basename(ref) },
        ...{ changedAt: changedAt({ dates: datesOf(s) }), notDownloaded: isAway(s) },
      };
    },
    pathOf: (ref) => join(folder.path, ref),
    async fetch(ref, { maxBytes, signal, expected }) {
      p.files().room();
      const at = await look(ref);
      if (at === 'gone') throw new XinuError('not_found', 'this file is not there any more');
      if (at === 'not_allowed') throw new XinuError('policy_blocked', 'this file is not open to this space');
      if (at.s.size > maxBytes) throw new XinuError('invalid_argument', 'the file is too large');
      const { real } = at;
      let version = expected.version;
      const mustBeSame = (s: FileFacts): void => {
        if (versionOf(s) !== version)
          throw new XinuError('conflict', 'the file has changed since it was looked at');
      };
      mustBeSame(at.s);
      if (folder.hostChoice) {
        const { data, sha256 } = await fromHost(
          host,
          { folderId: folder.hostChoice, relPath: ref },
          maxBytes,
        );
        const after = await look(ref);
        if (typeof after === 'string')
          throw new XinuError('permission_missing', 'This file is no longer available.');
        mustBeSame(after.s);
        if (!isOpen(real)) throw new XinuError('permission_missing', 'This folder was closed.');
        const labels = await ownIn(p.files(), { folderId: folder.id }, mine.labels, {
          paths: [real],
          digests: [sha256],
        });
        signal.throwIfAborted();
        const { sha256: blob } = await p.blobs().put(Readable.from([data]), {
          mediaType: typeByEnding(basename(real)),
          origin: 'untrusted',
          labels,
          maxBytes,
        });
        return { blob, labels };
      }
      const digest = await digestOf(real, () => signal.throwIfAborted());
      const labels = await ownIn(p.files(), { folderId: folder.id }, mine.labels, {
        ...{ paths: [real], digests: [digest] },
      });
      const file = await openReal(real, constants.O_RDONLY);
      // What it throws at its end reaches the store, which then keeps nothing.
      const whole = async function* (): AsyncGenerator<Uint8Array> {
        const now = await file.stat({ bigint: true });
        // To read one that lies in a cloud alone brings it here, which is no change of it. From then on it is held to that.
        if (isAway(at.s) && isBroughtHere(at.s, now)) version = versionOf(now);
        mustBeSame(now);
        yield* file.createReadStream({ autoClose: false, signal }) as AsyncIterable<Uint8Array>;
        mustBeSame(await file.stat({ bigint: true }));
      };
      try {
        const { sha256: blob } = await p.blobs().put(whole(), {
          ...{ mediaType: typeByEnding(basename(real)), origin: 'untrusted', labels, maxBytes },
        });
        if (blob !== digest) throw new XinuError('conflict', 'the file has changed while it was read');
        return { blob, labels };
      } finally {
        await file.close();
      }
    },
  };
  return source;
}

const bare = (ref: string): SourceHit => ({
  ...{ ref, name: '', kind: 'other', size: 0, dates: {}, matched: [] },
});
/** One file, of which the index of this Mac and the memory of the bots each know something. */
const joined = (a: SourceHit, b: SourceHit): SourceHit => ({
  ...{ ...b, ...a, matched: [...new Set([...a.matched, ...b.matched])] },
  ...(a.holdsAll === true || b.holdsAll === true ? { holdsAll: true } : {}),
});
const factsOf = (real: string): Promise<BigIntStats | null> =>
  lstat(real, { bigint: true }).catch(() => null);
type FileFacts = BigIntStats | { version: string; size: number; mtimeMs: number };
const datesOf = (s: FileFacts): { made?: number; changed: number } =>
  'version' in s
    ? { changed: s.mtimeMs }
    : {
        ...{ made: Number(s.birthtimeMs), changed: Number(s.mtimeMs) },
      };
/**
 * Another file at the same path has another number. Every write moves the time of its last change of any kind (`ctime`),
 * which no program can set back, as it can the time of its last writing. Both are taken as the disk has them.
 */
const versionOf = (s: FileFacts): string =>
  'version' in s ? s.version : `${s.ino}-${s.ctimeNs}-${s.mtimeNs}-${s.size}`;
/** A cloud folder shows the file with its size, and nothing of it is on the disk. */
const isAway = (s: FileFacts): s is BigIntStats => !('version' in s) && s.size > 0n && s.blocks === 0n;
const isBroughtHere = (before: BigIntStats, now: BigIntStats): boolean =>
  before.ino === now.ino && before.mtimeNs === now.mtimeNs && before.size === now.size;
/** The index knows no plural. Of "leases" it is asked for what begins with "lease". */
const singular = (word: string): string => (/^\p{L}{4,}[^s]s$/iu.test(word) ? word.slice(0, -1) : word);
