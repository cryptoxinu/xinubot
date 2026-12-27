import { rm } from 'node:fs/promises';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { ImportJob } from '../../bots/import/registry.ts';
import { textOf } from '../../bots/import/registry.ts';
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
import type { PinnedCopies } from '../pinned-copy.ts';
import { CATALOGUES, readCatalogue } from './catalogue.ts';
import { layoutOf, readManifest } from './manifest.ts';
import {
  type PlugIn,
  allPlugIns,
  currentOf,
  dropOffered,
  dropPlugIn,
  installPlugIn,
  isCurrent,
  offerPlugIn,
  reportOf,
  spoilPlugIn,
  versionsOf,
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
  stage,
  stageEntry,
} from './source.ts';
import { type Version, changesOf, installText } from './text.ts';
import { inspect, nameIn } from './trust.ts';
import type { Clean, ImportSource, TrustReport } from './types.ts';

FAULT: defineFaultPoints('plug-ins', ['plug_in_unpacked', 'plug_in_copied', 'plug_in_told']);

/** What accepting puts in force. `base`: the version that the owner was shown beside this one. */
interface Change {
  id: string;
  digest: string;
  importId: string;
  base: string | null;
}
type Why = 'install' | 'update' | 'back' | 'again';

export interface PlugInParts extends SourceParts {
  store: () => Store;
  blobs: () => BlobStore;
  clock: Clock;
  log: () => Logger;
  copies: PinnedCopies;
  proposals: () => Proposals;
  audit: () => AuditSink;
  ids: Pick<ServerIds, 'isTaken'>;
  clean: Clean;
}
const LABELS: Labels = { spaces: [], private: false, untrusted: true, privateSources: [] };
const changeOf = (p: Pick<Proposal, 'change'>): Change => p.change as unknown as Change;
const skillKeys = (r: Reader, id: string): string[] => settingKeysOf(r, `skill:${id}`);

/**
 * The plug-ins of the owner: folders of somebody else, of which instructions alone are used. An import copies and reads.
 * Installing, and turning one skill on, are two signatures of the owner. Nothing here runs anything.
 */
export class PlugIns {
  readonly #p: PlugInParts;
  /** What writes files does so one after another. */
  #last: Promise<unknown> = Promise.resolve();
  #isClosed = false;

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
    this.#isClosed = true;
    await this.#last;
  }
  #read<T>(fn: (r: Reader) => T): T {
    return this.#p.store().readTx(fn);
  }

  /** At the start: ends what a crash left, and holds every plug-in against its digest. */
  begin(): Promise<void> {
    return this.#turn(async () => {
      await rm(this.#p.scratch, { recursive: true, force: true });
      await this.#tidy();
      for (const p of this.#read(allPlugIns)) {
        if (this.#isClosed) return;
        if (p.state === 'installed') await this.#whole(p);
      }
      for (const p of this.#read(allPlugIns)) if (p.state === 'files_changed') await this.#offerAgain(p);
    });
  }
  /** A purge may have taken the import of one. */
  tidySoon(): void {
    this.#soon(() => this.#tidy());
  }
  async #tidy(): Promise<void> {
    const { store, copies, proposals } = this.#p;
    const marked = await copies.claimed('plugIn');
    store().tx((t) => {
      const open = proposals().open(t, 'extension').map(changeOf);
      for (const p of allPlugIns(t))
        if (p.state === 'offered' && !open.some((c) => c.id === p.id && c.digest === p.digest))
          t.prepare('DELETE FROM extensions WHERE id = ? AND digest = ?').run([p.id, p.digest]);
      for (const p of proposals().open(t, 'extension')) {
        const { id, digest } = changeOf(p);
        if (!versionsOf(t, id).some((v) => v.digest === digest)) proposals().lapse(t, p.id);
      }
      for (const id of marked) if (currentOf(t, id) === null) dropSettings(t, skillKeys(t, id));
    });
    for (const id of marked) await this.#sweep(id);
  }
  /** Deletes the copies that no row knows. */
  async #sweep(id: string): Promise<void> {
    const keep = this.#read((r) => versionsOf(r, id)).map((v) => v.digest);
    await this.#p.copies.remove(id, ...keep);
  }

  /** Copies, hashes and reads what the owner handed over, and asks for the signature. It installs nothing. */
  import(body: JsonObject, job: ImportJob): Promise<void> {
    return this.#turn(async () => {
      const input = inputOf(body);
      const { source } = input;
      if (source.kind === 'previous') return await this.#goBack(source.id, job);
      const { clean } = this.#p;
      const staged = await this.#stage(input);
      try {
        FAULT: await faultAt('plug_in_unpacked');
        requireGoing(job);
        const has = hasIn(staged.root);
        if (source.kind === 'catalogue' && source.entry === undefined) {
          job.report((await readCatalogue(staged.root, has, clean)) as unknown as JsonObject, 'ready');
          return;
        }
        if (source.kind !== 'catalogue' && CATALOGUES.some(has) && !(await this.#holdsParts(staged.root)))
          throw new XinuError('invalid_argument', 'this is a catalogue: choose one of its entries', {
            field: 'source',
          });
        await this.#offerNew(staged, source, job);
      } finally {
        await staged.done();
      }
    });
  }
  async #holdsParts(root: string): Promise<boolean> {
    return (
      ['skills', 'commands', 'SKILL.md'].some(hasIn(root)) ||
      (await readManifest(root, hasIn(root))).path !== null
    );
  }
  async #stage({ source, space }: PlugInInput): Promise<Staged> {
    const files = filesOfSource(source);
    if (files === null) throw new XinuError('invalid_argument', 'this source has no files of its own');
    const all = await stage(this.#p, files, space);
    if (source.kind !== 'catalogue' || source.entry === undefined) return all;
    try {
      return await stageEntry(all, source.entry);
    } catch (e) {
      await all.done();
      throw e;
    }
  }

  async #offerNew(staged: Staged, source: ImportSource, job: ImportJob): Promise<void> {
    const { copies, clean } = this.#p;
    const name = await nameIn(staged.root, hasIn(staged.root), { folder: staged.name, clean });
    const id = this.#read((r) => this.#idFor(r, name));
    try {
      await copies.claim(id, 'plugIn');
      const left = new Set(staged.left);
      const { digest } = await copies.copy(staged.root, id, null, leaving(left));
      FAULT: await faultAt('plug_in_copied');
      const files = await copies.files(id, digest, null);
      if (files === null) throw changedMeanwhile();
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
        name,
        left: [...left],
        clean,
      });
      const current = this.#read((r) => currentOf(r, id));
      const whole = await this.#against(current, { root, files, hooks }, report);
      requireGoing(job);
      const why = current === null ? 'install' : current.digest === digest ? 'again' : 'update';
      const skills = Object.fromEntries(found.map((f) => [f.skill.name, f.skill.digest]));
      job.report(report as unknown as JsonObject, 'ready', {
        also: (t) => {
          if (current === null && this.#idFor(t, name) !== id) throw changedMeanwhile();
          offerPlugIn(t, { id, digest, importId: job.importId, skills }, this.#p.clock.now());
          report.proposalId = this.#ask(t, { report, importId: job.importId, why, whole, base: current });
        },
      });
      FAULT: await faultAt('plug_in_told');
    } finally {
      await this.#sweep(id);
    }
  }
  /** What is new against the version that is installed; an empty text where there is none, or its files are gone. */
  async #against(current: PlugIn | null, next: Version, report: TrustReport): Promise<string> {
    if (current === null || current.digest === report.digest) return '';
    const { copies, clean } = this.#p;
    const files = await copies.files(current.id, current.digest, null);
    if (files === null) {
      report.previous = {
        digest: current.digest,
        diff: 'The files of the version before are no longer here.',
      };
      return '  The files of the version before are no longer here, so nothing can be compared.';
    }
    const root = copies.pathOf(current.id, current.digest);
    const hooks = await hooksIn(
      root,
      files.map((f) => f.path),
    );
    const { short, whole } = await changesOf({ root, files, hooks }, next, clean);
    report.previous = { digest: current.digest, diff: short };
    return whole;
  }
  /** The plug-in of this name that is here already, or an id that nothing else has. */
  #idFor(r: Reader, name: string): string {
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
      if (!TAKEN.includes(id) && !this.#p.ids.isTaken(r, id)) return id;
    }
  }

  /** The newest wish about a plug-in is the only one. */
  #ask(
    t: Tx,
    o: {
      report: TrustReport;
      importId: string;
      why: Why;
      whole: string;
      base: PlugIn | null;
      again?: number;
    },
  ): string {
    const { report, importId, why, whole, base } = o;
    const { id, digest, name } = report;
    const now = currentOf(t, id);
    if (now?.digest !== base?.digest || now?.state !== base?.state) throw changedMeanwhile();
    if (now?.digest === digest && now.state === 'installed')
      throw new XinuError('conflict', 'this plug-in is installed already, exactly as it is here', { id });
    this.#lapse(t, id);
    dropOffered(t, id, digest);
    const change: Change = { id, digest, importId, base: base?.digest ?? null };
    return this.#p.proposals().queue(t, {
      ...{ kind: 'extension', target: `extensions/${id}`, origin: 'imported', tainted: true, labels: LABELS },
      ...{ diff: installText(report, why, whole), short: installText(report, why, '') },
      source: { import: 'extension', importId, plugIn: id },
      change: change as unknown as Json,
      // A new import of the same files is a new question.
      same: { id, digest, importId, why, again: o.again ?? 0 },
      oneLine: `${why === 'update' ? 'Update' : 'Install'} the plug-in "${name}"? This turns nothing on.`,
    });
  }
  #lapse(t: Tx, id: string): void {
    for (const p of this.#p.proposals().open(t, 'extension'))
      if (changeOf(p).id === id) this.#p.proposals().lapse(t, p.id);
  }

  async #goBack(id: string, job: ImportJob): Promise<void> {
    const { copies } = this.#p;
    const [current, before] = this.#read((r) => [
      currentOf(r, id),
      versionsOf(r, id).find((v) => v.state === 'previous') ?? null,
    ]);
    const kept = before === null ? null : this.#read((r) => reportOf(r, before.importId));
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
    job.report(report as unknown as JsonObject, 'ready', {
      also: (t) => {
        report.proposalId = this.#ask(t, {
          ...{ report, importId: before.importId, why: 'back', whole, base: current },
          again: this.#p.clock.now(),
        });
      },
    });
  }

  /**
   * After a restore, or when somebody changed the files: takes them anew from where they came from. Only when they are, byte
   * by byte, those that the owner signed before, is the plug-in offered again.
   */
  async #offerAgain(p: PlugIn): Promise<void> {
    const { copies, blobs, store } = this.#p;
    const known = this.#read((r) => ({
      isAsked: this.#p
        .proposals()
        .open(r, 'extension')
        .some((x) => changeOf(x).id === p.id),
      report: reportOf(r, p.importId),
      blob: r.prepare('SELECT source_blob FROM imports WHERE id = ?').get([p.importId])?.['source_blob'],
    }));
    const { report } = known;
    if (known.isAsked || report === null || typeof known.blob !== 'string') return;
    try {
      const { input } = JSON.parse(await textOf(blobs(), known.blob)) as { input: JsonObject };
      const staged = await this.#stage(inputOf(input));
      try {
        const { digest } = await copies.copy(staged.root, p.id, null, leaving(new Set()));
        if (digest !== p.digest) return;
        store().tx((t) =>
          this.#ask(t, {
            ...{ report, importId: p.importId, why: 'again', whole: '', base: p },
            again: p.changedAt ?? 0,
          }),
        );
      } finally {
        await staged.done();
      }
    } catch (e) {
      // The folder is gone, or the owner has said no already. The notice has told them that it is off.
      if (!(e instanceof XinuError)) throw e;
      this.#p.log().info('plug_ins.not_offered', { id: p.id, code: e.code });
    } finally {
      await this.#sweep(p.id);
    }
  }

  /** In the transaction of the owner's signature. */
  accept(t: Tx, p: Proposal, { deviceId, authority }: Accepted): void {
    if (authority === undefined) throw new XinuError('needs_approval', 'this needs a signature');
    const { id, digest, importId, base } = changeOf(p);
    const current = currentOf(t, id);
    const next = versionsOf(t, id).find((v) => v.digest === digest);
    if (next === undefined || (current?.digest ?? null) !== base) throw changedMeanwhile();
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
    this.#soon(() => this.#sweep(id));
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
  pathOf(p: Pick<PlugIn, 'id' | 'digest'>): string {
    return this.#p.copies.pathOf(p.id, p.digest);
  }
  /** The skills of one, read just now out of files that are held against the digest. Null: it is off, or was just put off. */
  async open(id: string): Promise<FoundSkill[] | null> {
    const p = this.#read((r) => currentOf(r, id));
    if (p?.state !== 'installed') return null;
    const files = await this.#whole(p);
    if (files === null) return null;
    const paths = files.map((f) => f.path);
    const root = this.pathOf(p);
    try {
      const layout = layoutOf(paths, await readManifest(root, (x) => paths.includes(x)));
      const { found } = await skillsIn(root, id, paths, layout);
      return found.filter(({ skill }) => p.skills[skill.name] === skill.digest);
    } catch (e) {
      // The owner has removed it while it was read.
      if (e instanceof XinuError && this.#read((r) => currentOf(r, id))?.digest !== p.digest) return null;
      throw e;
    }
  }
  /** The files of a version that is installed. When one byte is another than was signed, the whole plug-in is off. */
  async #whole(p: PlugIn) {
    const { copies, store, clock } = this.#p;
    const files = await copies.files(p.id, p.digest, null);
    if (files !== null) return files;
    store().tx((t) => {
      if (!spoilPlugIn(t, p, clock.now())) return;
      const name = reportOf(t, p.importId)?.name ?? p.id;
      dropSettings(t, skillKeys(t, p.id));
      this.#lapse(t, p.id);
      this.#note(t, p.id, 'files_changed', { digest: p.digest });
      putNotice(t, {
        code: 'plug_in_changed',
        text: `The plug-in "${name}" is off: its files on this Mac are gone or are not those that you signed. Install it again to use it.`,
        labels: LABELS,
      });
    });
    return null;
  }
}

async function hooksIn(root: string, paths: string[]): Promise<ReadonlySet<string>> {
  return new Set(layoutOf(paths, await readManifest(root, (p) => paths.includes(p))).hooks);
}
const changedMeanwhile = (): XinuError =>
  new XinuError('conflict', 'the plug-in was changed in the meantime: import it again');
function requireGoing(job: ImportJob): void {
  if (job.signal.aborted) throw new XinuError('conflict', 'the import was stopped');
}
