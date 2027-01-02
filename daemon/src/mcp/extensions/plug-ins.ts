import { rm } from 'node:fs/promises';
import type { ExtensionOff, Json, JsonObject, Labels } from '@xinu/proto';
import type { ImportJob } from '../../bots/import/registry.ts';
import type { Accepted, Proposal, Proposals } from '../../bots/proposals.ts';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { dropSettings, settingKeysOf } from '../../policy/index.ts';
import type { AuditSink, Clock } from '../../ports.ts';
import { TAKEN } from '../../skills/disk-source.ts';
import type { BlobStore, Store, Tx } from '../../store/index.ts';
import type { ServerIds } from '../begin.ts';
import { slugOf } from '../config.ts';
import type { PlugInServer, PlugInServers } from '../from-plug-in.ts';
import type { PinnedCopies, PinnedFile } from '../pinned-copy.ts';
import { CATALOGUES, readCatalogue } from './catalogue.ts';
import { type GitAt, type GitWish, requireNoKey } from './git/address.ts';
import { DAMAGED, type Fetched, type GitFetcher } from './git/fetch.ts';
import { type LinkSource, meantBy } from './git/link.ts';
import { Line } from './line.ts';
import { layoutOf, readManifest } from './manifest.ts';
import {
  type PlugIn,
  allPlugIns,
  countFetch,
  currentOf,
  dropOffered,
  dropPlugIn,
  dropVersion,
  installPlugIn,
  isCurrent,
  offerPlugIn,
  reportOf,
  spoilPlugIn,
  versionsOf,
  wasShown,
} from './rows.ts';
import { type FoundSkill, skillsIn } from './skills.ts';
import {
  type PlugInInput,
  type SourceParts,
  type Staged,
  filesOfSource,
  hasIn,
  inputOf,
  leaving,
  sourceNow,
  stage,
  stageEntry,
  stageFetched,
} from './source.ts';
import { type Version, changesOf, installText, linkWords } from './text.ts';
import { inspect, localServerIn, nameIn } from './trust.ts';
import { type Clean, type ImportSource, type MeaningsReport, type TrustReport, notNow } from './types.ts';
import { outsideName } from '../../policy/outside-name.ts';

FAULT: defineFaultPoints('plug-ins', ['plug_in_unpacked', 'plug_in_copied', 'plug_in_told']);

/**
 * What accepting puts in force. `base`: the version that the owner was shown beside this one. `toldBy`: the import whose
 * report says what is different, which is another one than that of the files when the owner goes back.
 */
interface Change {
  id: string;
  digest: string;
  importId: string;
  base: string | null;
  toldBy: string;
}
interface Chat {
  threadId: string;
  bot: string;
  runId: string;
  /** Who named the link, for `linkWords`. */
  link: string | null;
  /** What was asked for, by which the tool knows the same wish again. */
  wish: string;
}
type Why = 'install' | 'update' | 'back' | 'again';

export interface PlugInParts extends SourceParts {
  store: () => Store;
  blobs: () => BlobStore;
  clock: Clock;
  log: () => Logger;
  copies: PinnedCopies;
  /** Null while the part of Xinu Bot that asks the owner is off. */
  proposals: () => Proposals | null;
  audit: () => AuditSink;
  ids: Pick<ServerIds, 'isTaken' | 'isBegun' | 'hold'>;
  /** What the owner calls this bot. */
  nameOf: (r: Reader, bot: string) => string;
  clean: Clean;
  /** Ends the connections of the servers that came with this plug-in. */
  disconnect: (t: Tx, id: string) => void;
  git: Pick<GitFetcher, 'fetch' | 'commitOf' | 'meanings' | 'newest'>;
}
/** The reason of an error: what was fetched is whole, and holds nothing that a bot could use. */
const NOTHING = 'no_plug_in';
const LABELS: Labels = { spaces: [], private: false, untrusted: true, privateSources: [] };
/** What the tool of a bot has written beside the import. */
const chatOf = ({ threadId, bot, runId, link, wish }: JsonObject): Chat | null =>
  typeof threadId === 'string' &&
  typeof bot === 'string' &&
  typeof runId === 'string' &&
  typeof wish === 'string'
    ? { threadId, bot, runId, wish, link: typeof link === 'string' ? link : null }
    : null;
export const changeOf = (p: Pick<Proposal, 'change'>): Change => p.change as unknown as Change;
const skillKeys = (r: Reader, id: string): string[] => settingKeysOf(r, `skill:${id}`);

/**
 * The plug-ins of the owner: folders of somebody else, of which instructions alone are used. An import copies and reads.
 * Installing, and turning one skill on, are two signatures of the owner. Nothing here runs anything.
 */
export class PlugIns implements PlugInServers {
  readonly #p: PlugInParts;
  /** What writes files does so one after another. */
  #last: Promise<unknown> = Promise.resolve();
  readonly #closing = new AbortController();
  /** One repository at a time, until its files are laid out: each can take a good part of the memory. */
  readonly #line = new Line();
  /** What is fetched again for a plug-in that is off, by `keyOf`. */
  readonly #fetching = new Map<string, Promise<void>>();
  /** What the disk said of each copy when its bytes were last those that the owner signed. */
  readonly #whole = new Map<string, string>();
  /** What was seen at the source of each plug-in that is off, by `nameOfTry`. `isOver`: nobody looks there again. */
  readonly #seen = new Map<string, { found: ExtensionOff['found']; isOver: boolean }>();
  /** Those whose source was away, by `nameOfTry`: when it is looked at again, and how often that was so. */
  readonly #later = new Map<string, { timer: { cancel: () => void } | null; times: number }>();

  constructor(p: PlugInParts) {
    this.#p = p;
  }

  #turn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#last.then(work);
    this.#last = mine.catch(() => undefined);
    return mine;
  }
  /** Behind the transaction that asks for it. */
  #soon(work: () => Promise<void>): void {
    this.#p.clock.setTimer(0, () => {
      if (!this.#isClosed) this.#turn(work).catch((e: unknown) => this.#p.log().error('plug_ins.tidy', e));
    });
  }
  async close(): Promise<void> {
    this.#closing.abort();
    for (const { timer } of this.#later.values()) timer?.cancel();
    this.#later.clear();
    await Promise.all(this.#fetching.values());
    await this.#last;
  }
  get #isClosed(): boolean {
    return this.#closing.signal.aborted;
  }
  #read<T>(fn: (r: Reader) => T): T {
    return this.#p.store().readTx(fn);
  }

  /**
   * At the start: ends what a crash left, and holds every version against its digest. After a restore no copy is there, so
   * all of them go off together, with one notice, and each is offered again as soon as its source can be reached.
   */
  begin(): Promise<void> {
    return this.#turn(async () => {
      await rm(this.#p.scratch, { recursive: true, force: true });
      await this.#tidy();
      const bad: PlugIn[] = [];
      for (const p of this.#read(allPlugIns)) {
        if (this.#isClosed) return;
        if (p.state !== 'files_changed' && (await this.#filesOf(p)) === null) bad.push(p);
      }
      if (bad.length > 0) this.#p.store().tx((t) => this.#putOff(t, bad));
      await this.#offerAll();
    });
  }
  /** A folder was opened, or Xinu Bot goes on: what is off may be there to be offered again. */
  offerSoon(): void {
    if (this.#read(allPlugIns).some((p) => p.state === 'files_changed' && !this.#isOver(p)))
      this.#soon(() => this.#offerAll());
  }
  #isOver(p: PlugIn): boolean {
    return this.#seen.get(nameOfTry(p))?.isOver === true;
  }
  #saw(p: PlugIn, found: ExtensionOff['found'], isOver = true): void {
    this.#seen.set(nameOfTry(p), { found, isOver });
  }
  /** Whether what the owner signed is still where it came from, for a plug-in that is off. */
  foundOf(r: Reader, p: PlugIn): ExtensionOff['found'] {
    if (this.#isAsked(r, p)) return 'offered';
    if (this.#fetching.has(keyOf(p))) return 'looking';
    return this.#seen.get(nameOfTry(p))?.found ?? 'not_looked';
  }
  async #offerAll(): Promise<void> {
    if (this.#p.proposals() === null) return;
    for (const p of this.#read(allPlugIns))
      if (p.state === 'files_changed' && !this.#isClosed) await this.#offerAgain(p);
  }
  /** A purge may have taken the import of one. */
  tidySoon(): void {
    this.#soon(() => this.#tidy());
  }
  async #tidy(): Promise<void> {
    const { store, copies, proposals } = this.#p;
    const marked = await copies.claimed('plugIn');
    const asks = proposals();
    store().tx((t) => {
      // What waits for the owner is judged only where somebody can say what waits.
      if (asks !== null) {
        const open = asks.open(t, 'extension').map(changeOf);
        for (const p of allPlugIns(t))
          if (p.state === 'offered' && !open.some((c) => c.id === p.id && c.digest === p.digest))
            t.prepare('DELETE FROM extensions WHERE id = ? AND digest = ?').run([p.id, p.digest]);
        for (const p of asks.open(t, 'extension')) {
          const { id, digest } = changeOf(p);
          if (!versionsOf(t, id).some((v) => v.digest === digest)) asks.lapse(t, p.id);
        }
      }
      for (const id of marked) if (currentOf(t, id) === null) dropSettings(t, skillKeys(t, id));
    });
    for (const id of marked) await this.#sweep(id);
  }
  /** Deletes the copies that no row knows, and that of a plug-in which is off and waits for no answer of the owner. */
  async #sweep(id: string): Promise<void> {
    const isKnown = this.#p.proposals() !== null;
    const keep = this.#read((r) =>
      versionsOf(r, id).filter((v) => v.state !== 'files_changed' || !isKnown || this.#isAsked(r, v)),
    );
    await this.#p.copies.remove(id, 'plugIn', ...keep.map((v) => v.digest));
  }
  #isAsked(r: Reader, { id, digest }: Pick<PlugIn, 'id' | 'digest'>): boolean {
    return this.#asksOf(r, id).includes(digest);
  }
  /** The digests of this plug-in of which the owner is asked. */
  #asksOf(r: Reader, id: string): string[] {
    const open = this.#p.proposals()?.open(r, 'extension') ?? [];
    return open.map(changeOf).flatMap((c) => (c.id === id ? [c.digest] : []));
  }

  /** Copies, hashes and reads what the owner handed over, and asks for the signature. It installs nothing. */
  async import(body: JsonObject, job: ImportJob): Promise<void> {
    const input = inputOf(body);
    const { source } = input;
    if (source.kind === 'previous') return await this.#turn(() => this.#goBack(source.id, job));
    const inLine = (work: () => Promise<void>): Promise<void> =>
      this.#line.run(work, { signal: job.signal, ended: stoppedImport });
    if (source.kind === 'link') return await inLine(() => this.#importLink(source, job));
    const wish = source.kind === 'git' ? source : await this.#importFiles({ ...input, source }, job);
    if (wish !== null) await inLine(() => this.#importWish(wish, source, job));
  }
  /** `isLink`: nobody has said that a plug-in is there, so a list of them is shown as one to choose from. */
  async #importWish(wish: GitWish, source: ImportSource, job: ImportJob, isLink = false): Promise<void> {
    const { clean } = this.#p;
    // An entry of a catalogue can name one too.
    requireNoKey(wish, clean);
    // It has no turn while it is fetched, so a slow server keeps nobody waiting but other repositories.
    const got = await this.#p.git.fetch(wish, job.signal);
    await this.#turn(async () => {
      requireGoing(job);
      const staged = await stageFetched(this.#p, got);
      try {
        if (isLink && (await this.#isCatalogue(staged.root)))
          return job.report(
            (await readCatalogue(staged.root, hasIn(staged.root), clean, got.at)) as unknown as JsonObject,
            'ready',
          );
        await this.#offerStaged(staged, source, job, got);
      } finally {
        await staged.done();
      }
    });
  }
  async #importLink(link: LinkSource, job: ImportJob): Promise<void> {
    const { git } = this.#p;
    const meant = meantBy(link);
    if (meant.is === 'path') {
      const all = await git.meanings(meant, job.signal);
      const [only] = all;
      if (only !== undefined && all.length === 1) return await this.#importGit(only, job);
      const report: MeaningsReport = { meanings: all.map((w) => ({ kind: 'git', ...w })) };
      for (const w of all) requireNoKey(w, this.#p.clean);
      return job.report(report as unknown as JsonObject, 'ready');
    }
    if (meant.is === 'known') return await this.#importGit(meant.wish, job);
    const [first, next] = await git.newest(meant.url, job.signal);
    if (first === undefined) return;
    try {
      await this.#importGit(first, job);
    } catch (e) {
      // The last finished version can be from before the repository was a plug-in.
      if (next === undefined || !(e instanceof XinuError) || e.details?.['reason'] !== NOTHING) throw e;
      await this.#importGit(next, job);
    }
  }
  #importGit(wish: GitWish, job: ImportJob): Promise<void> {
    return this.#importWish(wish, { kind: 'git', ...wish }, job, true);
  }
  /** What lies on this Mac. Gives the repository when that is where the entry of a catalogue lies. */
  #importFiles(input: PlugInInput & { source: ImportSource }, job: ImportJob): Promise<GitWish | null> {
    return this.#turn(async () => {
      requireGoing(job);
      const { source } = input;
      const staged = await this.#stage(input);
      if (!('root' in staged)) return staged;
      try {
        FAULT: await faultAt('plug_in_unpacked');
        requireGoing(job);
        const has = hasIn(staged.root);
        if (source.kind === 'catalogue' && source.entry === undefined) {
          job.report(
            (await readCatalogue(staged.root, has, this.#p.clean)) as unknown as JsonObject,
            'ready',
          );
          return null;
        }
        await this.#offerStaged(staged, source, job);
        return null;
      } finally {
        await staged.done();
      }
    });
  }
  async #offerStaged(staged: Staged, source: ImportSource, job: ImportJob, got?: Fetched): Promise<void> {
    const isCatalogue = await this.#isCatalogue(staged.root);
    // An entry can be the folder of its own catalogue, and never another catalogue on the web.
    if (isCatalogue && (source.kind !== 'catalogue' || got !== undefined))
      throw new XinuError(
        'invalid_argument',
        got === undefined
          ? 'this is a catalogue: choose one of its entries'
          : 'this is a catalogue: name the folder of one of its plug-ins, or the repository of one',
        { field: got === undefined ? 'source' : 'subdir' },
      );
    await this.#offerNew(staged, source, job, got);
  }
  async #isCatalogue(root: string): Promise<boolean> {
    return CATALOGUES.some(hasIn(root)) && !(await this.#holdsParts(root));
  }
  async #holdsParts(root: string): Promise<boolean> {
    return (
      ['skills', 'commands', 'SKILL.md'].some(hasIn(root)) ||
      (await readManifest(root, hasIn(root))).path !== null
    );
  }
  async #stage({ source, space }: PlugInInput & { source: ImportSource }): Promise<Staged | GitWish> {
    const files = filesOfSource(source);
    if (files === null) throw new XinuError('invalid_argument', 'this source has no files of its own');
    const all = await stage(this.#p, files, space);
    if (source.kind !== 'catalogue' || source.entry === undefined) return all;
    let entry: Staged | GitWish | null = null;
    try {
      entry = await stageEntry(all, source.entry, this.#p.clean);
      return entry;
    } finally {
      if (entry === null || !('root' in entry)) await all.done();
    }
  }

  async #offerNew(staged: Staged, source: ImportSource, job: ImportJob, got?: Fetched): Promise<void> {
    const { copies, clean, ids } = this.#p;
    const name = await nameIn(staged.root, hasIn(staged.root), { folder: staged.name, clean });
    const id = this.#read((r) => this.#idFor(r, name));
    // From here on until its row is there, no server gets this id.
    const release = ids.hold(id);
    // What this is held against is what was installed when it began: a Remove meanwhile ends it.
    const current = this.#read((r) => currentOf(r, id));
    try {
      await copies.claim(id, 'plugIn');
      const left = new Set(staged.left);
      const { digest } = await copies.copy(staged.root, id, null, leaving(left));
      FAULT: await faultAt('plug_in_copied');
      const state = copies.stateOf(id, digest);
      const files = await copies.files(id, digest, null);
      if (state === null || files === null) throw changedMeanwhile();
      const root = copies.pathOf(id, digest);
      const paths = new Set(files.map((f) => f.path));
      if ((await nameIn(root, (p) => paths.has(p), { folder: staged.name, clean })) !== name)
        throw changedMeanwhile();
      const { report, found, hooks } = await inspect({
        root,
        id,
        digest,
        files,
        source,
        git: got?.at ?? null,
        name,
        left: [...left],
        notes: got?.notes ?? [],
        clean,
      });
      if (got !== undefined && report.items.length === 0)
        throw new XinuError('invalid_argument', 'there is nothing in this repository that a bot can use', {
          ...{ field: 'url', reason: NOTHING },
        });
      const whole = await this.#against(current, { root, files, hooks }, report);
      requireGoing(job);
      // What was read is what the digest says.
      if (copies.stateOf(id, digest) !== state) throw changedMeanwhile();
      const why = current === null ? 'install' : current.digest === digest ? 'again' : 'update';
      const skills = Object.fromEntries(found.map((f) => [f.skill.name, f.skill.digest]));
      job.report(report as unknown as JsonObject, 'ready', {
        also: (t) => {
          if (current === null && this.#idFor(t, name, id) !== id) throw changedMeanwhile();
          offerPlugIn(t, { id, digest, importId: job.importId, skills }, this.#p.clock.now());
          const from = { importId: job.importId, toldBy: job.importId, chat: chatOf(job.more) };
          report.proposalId = this.#ask(t, { report, ...from, why, whole, base: current });
        },
      });
      FAULT: await faultAt('plug_in_told');
    } finally {
      await this.#sweep(id).finally(release);
    }
  }
  /** What is new against the version that is installed; an empty text where there is none, or its files are gone. */
  async #against(current: PlugIn | null, next: Version, report: TrustReport): Promise<string> {
    if (current === null || current.digest === report.digest) return '';
    const { copies, clean } = this.#p;
    const files = await copies.files(current.id, current.digest, null);
    const git = this.#read((r) => reportOf(r, current.importId))?.git;
    const from = git === undefined ? {} : { git };
    if (files === null) {
      report.previous = { digest: current.digest, ...from };
      return '  The files of the version before are no longer here, so nothing can be compared.';
    }
    const root = copies.pathOf(current.id, current.digest);
    const hooks = await hooksIn(
      root,
      files.map((f) => f.path),
    );
    const { changes, whole } = await changesOf({ root, files, hooks }, next, clean);
    report.previous = { digest: current.digest, changes, ...from };
    return whole;
  }
  /** The plug-in of this name that is here already, or an id that nothing else has. `held`: by whoever asks. */
  #idFor(r: Reader, name: string, held?: string): string {
    const slug = /[a-z0-9]/i.test(name.normalize('NFKD')) ? slugOf(name) : 'plug-in';
    for (let n = 1; ; n++) {
      const end = n === 1 ? '' : `-${n}`;
      const id = `${slug.slice(0, 64 - end.length).replace(/-+$/, '')}${end}`;
      const mine = versionsOf(r, id);
      const known = mine.find(isCurrent) ?? mine[0];
      if (known !== undefined) {
        if (reportOf(r, known.importId)?.name === name) return id;
        continue;
      }
      const { ids } = this.#p;
      if (!TAKEN.includes(id) && (id === held || !ids.isBegun(id)) && !ids.isTaken(r, id)) return id;
    }
  }

  /** The newest wish about a plug-in is the only one. */
  #ask(
    t: Tx,
    o: {
      report: TrustReport;
      importId: string;
      toldBy: string;
      why: Why;
      whole: string;
      base: PlugIn | null;
      again?: number;
      /** Where a bot was asked for it. The question then stands there too. */
      chat?: Chat | null;
    },
  ): string {
    const { report, importId, toldBy, why, whole, base } = o;
    const { id, digest, name } = report;
    const { clean } = this.#p;
    const now = currentOf(t, id);
    if (now?.digest !== base?.digest || now?.state !== base?.state) throw changedMeanwhile();
    if (now?.digest === digest && now.state === 'installed')
      throw new XinuError('conflict', 'this plug-in is installed already, exactly as it is here', { id });
    this.#lapse(t, id);
    dropOffered(t, id, digest);
    const change: Change = { id, digest, importId, toldBy, base: base?.digest ?? null };
    // What the owner brings in on their own page needs no word about it.
    const { chat = null } = o;
    const named = chat === null ? '' : linkWords(chat.link, outsideName(this.#p.nameOf(t, chat.bot)));
    return (this.#p.proposals() ?? notNow('proposals')).queue(t, {
      ...{ kind: 'extension', target: `extensions/${id}`, origin: 'imported', tainted: true, labels: LABELS },
      // Each part was cleaned by itself. Side by side two of them can look like a secret.
      diff: clean(installText(report, why, whole, named)),
      short: clean(installText(report, why, '', named)),
      source: { import: 'extension', importId, plugIn: id, ...chat },
      change: change as unknown as Json,
      // A new import of the same files is a new question.
      same: { id, digest, importId, why, again: o.again ?? 0 },
      oneLine: `${why === 'update' ? 'Update' : 'Install'} the plug-in "${outsideName(name)}"? This turns nothing on.${named === '' ? '' : ` ${clean(named)}`}`,
    });
  }
  #lapse(t: Tx, id: string): void {
    const asks = this.#p.proposals();
    for (const p of asks?.open(t, 'extension') ?? []) if (changeOf(p).id === id) asks?.lapse(t, p.id);
  }

  async #goBack(id: string, job: ImportJob): Promise<void> {
    const { copies } = this.#p;
    const [current, before] = this.#read((r) => [
      currentOf(r, id),
      versionsOf(r, id).find((v) => v.state === 'previous') ?? null,
    ]);
    const kept = before === null ? null : this.#read((r) => reportOf(r, before.importId));
    const state = before === null ? null : copies.stateOf(id, before.digest);
    const files = before === null ? null : await copies.files(id, before.digest, null);
    if (before === null || kept === null || files === null)
      throw new XinuError('not_found', 'there is no version before of this plug-in', { field: 'id' });
    const { previous, proposalId, ...rest } = kept;
    void [previous, proposalId];
    const report: TrustReport = { ...rest, source: { kind: 'previous', id } };
    const root = copies.pathOf(id, before.digest);
    const hooks = await hooksIn(
      root,
      files.map((f) => f.path),
    );
    const whole = await this.#against(current, { root, files, hooks }, report);
    if (state === null || copies.stateOf(id, before.digest) !== state) throw changedMeanwhile();
    job.report(report as unknown as JsonObject, 'ready', {
      also: (t) => {
        report.proposalId = this.#ask(t, {
          ...{ report, importId: before.importId, toldBy: job.importId, why: 'back', whole, base: current },
          again: this.#p.clock.now(),
        });
      },
    });
  }

  /**
   * After a restore, or when somebody changed the files: takes them anew from where they came from. Only when they are, byte
   * by byte, those that the owner signed before, is the plug-in offered again. A source that cannot be reached yet, such as
   * a folder that is not open, is tried again. While the owner is asked for another version of it, which they have imported
   * themselves, nothing is offered: that would take their question away. `got`: of one from a repository, what was fetched at
   * the commit it was signed with.
   */
  async #offerAgain(p: PlugIn, got?: Fetched): Promise<void> {
    const { copies, store, log } = this.#p;
    const isAsked = this.#read((r) => this.#isAsked(r, p));
    if (this.#isOver(p)) return;
    // The older copy may just have failed its check. Keep only what the open question still needs.
    if (this.#read((r) => this.#isAskedOther(r, p))) return this.#sweep(p.id);
    if (isAsked && (await copies.check(p.id, p.digest, null))) return this.#saw(p, 'same_files');
    const report = this.#read((r) => reportOf(r, p.importId));
    let isOffered = false;
    let found: ExtensionOff['found'] = 'unreachable';
    try {
      if (report === null) return this.#saw(p, 'not_known', false);
      if (report.git !== undefined && got === undefined) return this.#fetchAgain(p, report.git);
      const staged =
        got === undefined ? await this.#stageAgain(report.source) : await stageFetched(this.#p, got);
      try {
        // Marked first, as every copy is: whoever cleans up knows it by that, and no other reader takes it for its own.
        await copies.claim(p.id, 'plugIn');
        const { digest } = await copies.copy(staged.root, p.id, null, leaving(new Set()));
        found = digest === p.digest ? 'same_files' : 'other_files';
        if (digest === p.digest && !isAsked) {
          const { previous, proposalId, ...own } = report;
          // They tell of the version that was installed when this one was signed, and of that question.
          void [previous, proposalId];
          isOffered = store().tx((t) => {
            // Asked for while the files were copied. Once that is answered, this one is looked at again.
            if (this.#isAskedOther(t, p)) return false;
            this.#ask(t, {
              ...{ report: own, importId: p.importId, toldBy: p.importId, why: 'again', whole: '', base: p },
              again: p.changedAt ?? 0,
            });
            return true;
          });
          if (!isOffered) return;
        } else isOffered = digest === p.digest;
        this.#saw(p, found);
        this.#notLater(p);
      } finally {
        await staged.done();
      }
    } catch (e) {
      // The notice has told the owner that it is off. One that cannot be offered keeps no other from it.
      if (e instanceof XinuError) log().info('plug_ins.not_offered', { id: p.id, code: e.code });
      else log().error('plug_ins.not_offered', e, { id: p.id });
      const isAway = e instanceof XinuError && e.code === 'not_found';
      this.#saw(p, found, !isAway);
      if (isAway) this.#lookLater(p);
    } finally {
      // A question whose files are gone could be signed for nothing.
      if (isAsked && !isOffered)
        store().tx((t) => {
          if (this.#isAsked(t, p)) this.#lapse(t, p.id);
        });
      await this.#sweep(p.id);
    }
  }

  #isAskedOther(r: Reader, { id, digest }: PlugIn): boolean {
    return this.#asksOf(r, id).some((d) => d !== digest);
  }

  /** Its source was away. It is looked at again after an hour, then after six, and then once a day, without a word. */
  #lookLater(p: PlugIn): void {
    const name = nameOfTry(p);
    const { timer = null, times = 0 } = this.#later.get(name) ?? {};
    if (timer !== null || this.#isClosed) return;
    const wait = LATER_MS[Math.min(times, LATER_MS.length - 1)] ?? 0;
    const again = this.#p.clock.setTimer(wait, () => {
      this.#later.set(name, { timer: null, times: times + 1 });
      this.#soon(async () => {
        const now = this.#read((r) => currentOf(r, p.id));
        if (now?.state === 'files_changed' && nameOfTry(now) === name) {
          this.#saw(p, this.#seen.get(name)?.found ?? 'not_looked', false);
          await this.#offerAgain(now);
        } else this.#notLater(p);
      });
    });
    this.#later.set(name, { timer: again, times });
  }
  #notLater(p: PlugIn): void {
    const name = nameOfTry(p);
    this.#later.get(name)?.timer?.cancel();
    this.#later.delete(name);
  }

  /**
   * `source`: as the report of the import says it. What the owner handed over is in no set of a backup, since it can hold
   * more than they know of, and so an archive is gone after a restore and has to be chosen again.
   */
  async #stageAgain(source: ImportSource): Promise<Staged> {
    const files = filesOfSource(source);
    const row =
      files?.kind === 'folder'
        ? this.#read((r) =>
            r.prepare('SELECT path, space FROM folders WHERE id = ?').get([files.place.folderId]),
          )
        : undefined;
    const space = String(row?.['space'] ?? 'personal');
    const pathOf = (): string | null => (row === undefined ? null : String(row['path']));
    const now = sourceNow(source, () => this.#p.folders().list(space), pathOf);
    const staged = await this.#stage({ source: now, space });
    // The catalogue names a repository now, where it held the files themselves when the owner signed.
    if (!('root' in staged)) throw new XinuError('not_found', 'its files are no longer in the catalogue');
    return staged;
  }
  /** Fetches the commit that the owner has signed once more, behind everything else. */
  #fetchAgain(p: PlugIn, at: GitAt): void {
    const key = keyOf(p);
    if (this.#fetching.has(key) || this.#isClosed) return;
    const { git, log, store } = this.#p;
    // Another question that is answered, or a start after the pause of a restore, looks at once. The timer does so for each.
    const isBusy = ['paused', 'timeout', 'tool_failed'];
    const fetchIt = async (): Promise<void> => {
      let got: Fetched;
      try {
        got = await git.fetch(at, this.#closing.signal);
      } catch (e) {
        if (this.#isClosed) return;
        const code = e instanceof XinuError ? e.code : 'internal';
        const isDamaged = e instanceof XinuError && e.details?.['reason'] === DAMAGED;
        log().info('plug_ins.not_fetched', { id: p.id, code });
        // This commit is what it is: only the timer looks whether the server gives it out whole one day.
        this.#saw(p, 'unreachable', isDamaged || !isBusy.includes(code));
        this.#lookLater(p);
        return;
      }
      await this.#turn(async () => {
        const now = this.#read((r) => currentOf(r, p.id));
        // The owner can have removed or replaced it meanwhile.
        if (now === null || now.state !== 'files_changed' || nameOfTry(now) !== nameOfTry(p)) return;
        if (!this.#isClosed) await this.#offerAgain(now, got);
      });
    };
    const work = async (): Promise<void> => {
      if (!store().tx((t) => countFetch(t, p, 1))) {
        // Xinu Bot would never come up again. The owner can still import it anew.
        log().info('plug_ins.not_fetched', { id: p.id, code: 'ended_twice' });
        this.#notLater(p);
        this.#saw(p, 'import_again');
        return;
      }
      try {
        await fetchIt();
      } finally {
        // It has ended, also by a stop in good order. A crash takes nothing back.
        store().tx((t) => countFetch(t, p, -1));
      }
    };
    const done = this.#line
      .run(work, { signal: this.#closing.signal, isQuiet: true, ended: stoppedImport })
      .catch((e: unknown) => {
        if (!this.#isClosed) log().error('plug_ins.not_fetched', e, { id: p.id });
      })
      .finally(() => this.#fetching.delete(key));
    this.#fetching.set(key, done);
  }

  /**
   * Whether the version of a repository that the owner named means another commit by now. What stands there then is
   * imported as they did it themselves: they read what is different and sign it, and until then the one they have goes on. A
   * commit that they were shown once is not brought a second time. One that was named by its commit stays as it is.
   */
  async lookForNewer(begin: (input: JsonObject) => void): Promise<void> {
    const { git, log } = this.#p;
    if (this.#p.proposals() === null) return;
    for (const p of this.installed()) {
      if (this.#isClosed) return;
      const report = this.#read((r) => reportOf(r, p.importId));
      const at = report?.source.kind === 'git' ? report.git : undefined;
      if (at?.version === undefined) continue;
      const { url, version, subdir } = at;
      try {
        const commit = await git.commitOf({ url, version }, this.#closing.signal);
        // While something of it waits for the owner, that question stays as it is.
        const isKnown = this.#read(
          (r) => commit === at.commit || this.#asksOf(r, p.id).length > 0 || wasShown(r, p.id, commit),
        );
        if (isKnown) continue;
        const source = { kind: 'git', url, version, ...(subdir === undefined ? {} : { subdir }) };
        begin({ source });
      } catch (e) {
        if (this.#isClosed) return;
        // A repository that is away keeps none of the others from being looked at, and the next look asks again.
        if (e instanceof XinuError) log().info('plug_ins.no_look', { id: p.id, code: e.code });
        else log().error('plug_ins.no_look', e, { id: p.id });
      }
    }
  }

  /** In the transaction of the owner's signature. */
  accept(t: Tx, p: Proposal, { deviceId, authority }: Accepted): void {
    if (authority === undefined) throw new XinuError('needs_approval', 'this needs a signature');
    const { id, digest, importId, base } = changeOf(p);
    const current = currentOf(t, id);
    const next = versionsOf(t, id).find((v) => v.digest === digest);
    if (next === undefined || (current?.digest ?? null) !== base) throw changedMeanwhile();
    if (this.#p.copies.stateOf(id, digest) === null) throw changedMeanwhile();
    installPlugIn(t, { id, digest, importId });
    // What is the same, byte by byte, keeps what the owner signed of it. What was off for changed files stays off.
    const stays = (key: string): boolean => {
      const name = key.slice(`skill:${id}:`.length);
      return (
        current?.state === 'installed' &&
        next.skills[name] !== undefined &&
        next.skills[name] === current.skills[name]
      );
    };
    dropSettings(
      t,
      skillKeys(t, id).filter((key) => !stays(key)),
    );
    this.#note(t, id, 'installed', { digest, deviceId });
    this.#settle(t);
    // Its files lay here while the owner read. What is no longer what they signed goes off at once.
    this.#soon(async () => {
      await this.#sweep(id);
      await this.look();
    });
  }
  refuse(t: Tx, p: Proposal): void {
    const { id, digest } = changeOf(p);
    t.prepare("DELETE FROM extensions WHERE id = ? AND digest = ? AND state = 'offered'").run([id, digest]);
    this.#note(t, id, 'refused', { digest });
    this.#soon(() => this.#sweep(id));
  }

  /** Everything of it ends in this transaction. Its files go right after, or at the next start. */
  remove(t: Tx, id: string, deviceId: string): void {
    if (versionsOf(t, id).length === 0) throw new XinuError('not_found', 'there is no such plug-in');
    dropSettings(t, skillKeys(t, id));
    this.#lapse(t, id);
    dropPlugIn(t, id);
    this.#p.disconnect(t, id);
    this.#settle(t);
    this.#note(t, id, 'removed', { deviceId });
  }
  removed(id: string): Promise<void> {
    return this.#turn(() => this.#sweep(id));
  }

  #note(t: Tx, id: string, what: string, more: JsonObject = {}): void {
    this.#p.audit().append(t, { kind: 'extension', body: { plugIn: id, what, ...more } });
  }

  /** Those whose skills may be used, as far as the rows say. */
  installed(): PlugIn[] {
    return this.#read(allPlugIns).filter((p) => p.state === 'installed');
  }
  stateOf({ id, digest }: Pick<PlugIn, 'id' | 'digest'>): string | null {
    return this.#p.copies.stateOf(id, digest);
  }
  /** Reads those again of which a file was touched since they were last whole, and puts off what is another one now. */
  async look(): Promise<void> {
    for (const p of this.installed()) {
      const state = this.stateOf(p);
      if (state === null || this.#whole.get(keyOf(p)) !== state) await this.#signed(p);
    }
  }
  /** The skills of one, read just now out of files that are held against the digest. Null: it is off, or was just put off. */
  async open(id: string): Promise<FoundSkill[] | null> {
    const p = this.#read((r) => currentOf(r, id));
    if (p?.state !== 'installed') return null;
    const files = await this.#signed(p);
    if (files === null) return null;
    const paths = files.map((f) => f.path);
    const root = this.#p.copies.pathOf(p.id, p.digest);
    try {
      const layout = layoutOf(paths, await readManifest(root, (x) => paths.includes(x)));
      const { found } = await skillsIn(root, id, paths, layout);
      // What was changed since the files were held against the digest is not what the owner signed.
      return found.filter(({ skill }) => p.skills[skill.name] === skill.digest);
    } catch (e) {
      // The owner has removed it while it was read.
      if (e instanceof XinuError && this.#read((r) => currentOf(r, id))?.digest !== p.digest) return null;
      throw e;
    }
  }
  /** A server of one that is installed, read just now out of files that are held against the digest. */
  async server(id: string, name: string): Promise<PlugInServer | null> {
    const p = this.#read((r) => currentOf(r, id));
    if (p?.state !== 'installed') return null;
    const files = await this.#signed(p);
    if (files === null) return null;
    const root = this.#p.copies.pathOf(p.id, p.digest);
    const paths = files.map((f) => f.path);
    const given = await localServerIn(root, paths, name, this.#p.clean);
    const called = this.#read((r) => reportOf(r, p.importId))?.name ?? p.id;
    return given === null
      ? null
      : { root, given, part: { id, name: called, server: name, digest: p.digest } };
  }
  /** The files of a copy, or null when one byte of it is another than its digest says. */
  async #filesOf(p: PlugIn): Promise<PinnedFile[] | null> {
    // Before they are read, so that a change while they are is seen by the next look.
    const state = this.stateOf(p);
    const files = await this.#p.copies.files(p.id, p.digest, null);
    if (state === null || files === null) this.#whole.delete(keyOf(p));
    else this.#whole.set(keyOf(p), state);
    return files;
  }
  /** The files of a version that is installed. When they are not those that were signed, the whole plug-in is off. */
  async #signed(p: PlugIn): Promise<PinnedFile[] | null> {
    const files = await this.#filesOf(p);
    if (files === null) this.#p.store().tx((t) => this.#putOff(t, [p]));
    return files;
  }

  /** Everything whose files are not whole any more ends in one transaction, and the owner reads one notice of it. */
  #putOff(t: Tx, bad: readonly PlugIn[]): void {
    let isNews = false;
    for (const p of bad) {
      if (p.state !== 'installed') {
        // Nobody can install a version whose files are gone, whether it waits for the first time or is the one before.
        if (this.#isAsked(t, p)) this.#lapse(t, p.id);
        dropVersion(t, p);
        continue;
      }
      if (!spoilPlugIn(t, p, this.#p.clock.now())) continue;
      isNews = true;
      dropSettings(t, skillKeys(t, p.id));
      // What the owner is asked about another version stands: they have imported it themselves, and its files are whole.
      this.#note(t, p.id, 'files_changed', { digest: p.digest });
    }
    if (isNews) this.#tell(t);
  }
  /** One notice for all that are off, in the place of the one before. */
  #tell(t: Tx): void {
    closeNotices(t);
    const names = allPlugIns(t)
      .filter((p) => p.state === 'files_changed')
      .map((p) => `"${outsideName(reportOf(t, p.importId)?.name ?? p.id)}"`);
    putNotice(t, { code: CHANGED, text: offText(names), labels: LABELS });
  }
  /** Once none is off any more, the notice has nothing to say. */
  #settle(t: Tx): void {
    if (!allPlugIns(t).some((p) => p.state === 'files_changed')) closeNotices(t);
  }
}

const CHANGED = 'plug_in_changed';
function closeNotices(t: Tx): void {
  const open = t
    .prepare(
      "SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
    )
    .all([CHANGED]);
  for (const { id } of open) t.updateCard(String(id), { state: 'resolved', resolvedBy: null });
}
/** So many are named. The page of the plug-ins shows each. */
const MOST_NAMED = 20;
function offText(names: readonly string[]): string {
  const [first = '', ...others] = names;
  if (others.length === 0)
    return `The plug-in ${first} is off: its files on this Mac are gone or are not those that you signed. Install it again to use it.`;
  const more = names.length - MOST_NAMED;
  const named = more > 0 ? [...names.slice(0, MOST_NAMED), `${more} more`] : names;
  const all = `${named.slice(0, -1).join(', ')} and ${named.at(-1) ?? ''}`;
  return `${names.length} plug-ins are off: ${all}. Their files on this Mac are gone or are not those that you signed. Install them again to use them.`;
}

const keyOf = (p: Pick<PlugIn, 'id' | 'digest'>): string => `${p.id}/${p.digest}`;
const HOUR_MS = 60 * 60_000;
const LATER_MS = [HOUR_MS, 6 * HOUR_MS, 24 * HOUR_MS];
/** One that goes off once more is tried once more. */
const nameOfTry = (p: PlugIn): string => `${keyOf(p)} ${p.changedAt ?? 0}`;

async function hooksIn(root: string, paths: string[]): Promise<ReadonlySet<string>> {
  return new Set(layoutOf(paths, await readManifest(root, (p) => paths.includes(p))).hooks);
}
const changedMeanwhile = (): XinuError =>
  new XinuError('conflict', 'the plug-in was changed in the meantime: import it again');
const stoppedImport = (): XinuError => new XinuError('conflict', 'the import was stopped');
function requireGoing(job: ImportJob): void {
  if (job.signal.aborted) throw stoppedImport();
}
