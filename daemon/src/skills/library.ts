import type { TaskJson } from '../tasks/schema/types.ts';
import { filesOf } from '../tasks/teach/files.ts';
import type { HomeRepo, HomeView } from '../bots/home-repo.ts';
import { shownIn } from '../bots/skill-front.ts';
import type { Reader } from '../engine/rows.ts';
import type { Workspace } from '../engine/workspace.ts';
import { Quoted, XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { ChangedItem } from '../policy/registries.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { headOf } from '../tools/cut.ts';
import { sha256 } from '../tools/files/hash.ts';
import { copySkill, rootOf } from './copy.ts';
import type { DiskSkills } from './disk-source.ts';
import { type Findable, type Finding, closest, findSkills, isMisspelt, plain } from './find.ts';
import type { Hidden } from './hidden.ts';
import { SKILL_FILE, digestOf, readSkill, requireSize, scriptsIn } from './folder.ts';
import { allowedScripts, scriptIn } from './scripts.ts';
import { HomeSkills, isBroken } from './home-source.ts';
import { entryOf, indexText } from './index-text.ts';
import { hidesNothing } from './hidden.ts';
import {
  type OffReason,
  SKILL_KEY,
  type SkillSettings,
  checkSetting,
  settingIn,
  isVouched,
  isImported,
  isOnFor,
  lineOf,
  mayCopy,
  settingsOf,
  whyOff,
} from './settings.ts';
import { EVERYDAY } from './everyday.ts';
import { type Similar, nearness, textsOf } from './similar.ts';
import type { BrokenSkill, ListedSkill, SkillFiles, SkillOrigin, SkillRef, SkillSource } from './types.ts';
import { noteUse, usesOf } from './uses.ts';

/** A longer body is cut at the end of a line; the whole of it is in the copy (rule 8). */
export const MAX_BODY = 12_000;
/** Of the skills of one bot's own, those that are on (rule 19). */
export const MAX_OWN = 40;
/** So many that the index has no line for are named beside a message with theirs. */
const MOST_OTHERS = 3;

export interface Loaded {
  body: string;
  /** The folder of the copies, from the `files/` of the run. */
  root: string;
  files: string[];
  blockedScripts: string[];
  truncated: boolean;
  /** What nobody sees on a screen and was taken out of the body. */
  hidden: Hidden;
}
export interface SkillState {
  qualifiedName: string;
  line: string;
  enabled: boolean;
  digest: string;
  reason?: string;
  uses30d: number;
  lastUsedAt?: number;
}
/** What the sheet of one skill says beside its text. No word of its author is in it. */
export interface SkillFacts extends SkillState {
  trusted: boolean;
  /** The owner has signed that this text counts as theirs. */
  vouched: boolean;
  files: number;
  scripts: number;
  hidden: Hidden;
}
export interface SkillLibrary {
  /** What this bot can load in this space, one of each name, in the order of precedence. */
  listFor(bot: string, space: string): Promise<SkillRef[]>;
  /** By its name or its whole name. `not_found` names those that are spelt nearly so. */
  resolve(bot: string, space: string, name: string): Promise<SkillRef>;
  /** Reads the bytes once, holds them against the pinned digest, and copies these bytes for the run. */
  materialise(ref: SkillRef, runId: string, pinned?: { task: TaskJson; space: string }): Promise<Loaded>;
  /** All of one that is on, with its programs, for the bot's own Mac. */
  whole(bot: string, space: string, name: string): Promise<{ skill: SkillRef; files: SkillFiles }>;
  /** What the words of the owner ask for; nothing when it is not clear. */
  find(bot: string, space: string, said: string): Promise<Finding[]>;
  /** Every skill there is for this bot, also those that are off and folders that are none. */
  states(bot: string, space: string): Promise<SkillState[]>;
  /** The same of one, by its name or its whole name, with what it hides. */
  show(bot: string, space: string, name: string): Promise<SkillFacts>;
  /** In `wire`: one more place where skills come from. */
  addSource(s: SkillSource): void;
}
declare module '../host.ts' {
  interface PortMap {
    skills: SkillLibrary;
  }
}

const ORDER: readonly SkillOrigin[] = ['bot', 'shared', 'builtin', 'external', 'plugin'];
const WHY: Readonly<Record<OffReason, string>> = {
  switched_off: 'the owner has switched it off',
  changed: 'it is not what the owner allowed; it was changed since',
  not_enabled: 'the owner has not switched it on yet',
};

const UNNAMED =
  'Its name is not told here, since it may be of the other space; the files of the bots are in Settings.';

export interface LibraryParts {
  store: () => Store;
  clock: Clock;
  home: () => HomeRepo;
  workspaces: () => Workspace;
  builtin: DiskSkills;
  external: DiskSkills;
  /** The spaces of a bot. */
  worksIn: (r: Reader, bot: string) => readonly string[] | null;
  /** Tells the owner, once for each skill and digest. False: there is no chat that may show it. */
  tell: (t: Tx, ref: ListedSkill, runId: string | null) => boolean;
  similar: () => Similar | null;
  /** The bots that are at work. */
  bots: () => readonly string[];
  failed: (e: unknown) => void;
}
interface Seen {
  skill: ListedSkill;
  off: OffReason | null;
  /** An import that is called as one that ships: it has its whole name only, also when the other one is off. */
  whole: boolean;
}

export class Library implements SkillLibrary {
  readonly #o: LibraryParts;
  readonly own: HomeSkills;
  readonly shared: HomeSkills;
  readonly #sources: SkillSource[];
  /** The digests of the skills that ship, as they were when this process began. */
  readonly #pinned = new Map<string, string>();
  readonly #told = new Set<string>();
  /** To which bot a listed skill belongs, for reading it. */
  readonly #botOf = new WeakMap<SkillRef, string>();

  constructor(o: LibraryParts) {
    this.#o = o;
    this.own = new HomeSkills('bot', o);
    this.shared = new HomeSkills('shared', o);
    this.#sources = [this.own, this.shared, o.external, o.builtin];
  }

  addSource(s: SkillSource): void {
    if (this.#sources.some((x) => x.origin === s.origin))
      throw new XinuError('conflict', `there is already a source of ${s.origin} skills`);
    this.#sources.push(s);
  }

  /** At the start: what ships is what it is now. */
  async pin(): Promise<void> {
    for (const { qualifiedName, digest } of await this.#o.builtin.list())
      this.#pinned.set(qualifiedName, digest);
  }

  settings(): SkillSettings {
    return this.#o.store().readTx(settingsOf);
  }

  /**
   * All that is there for this bot in this space, in the order of precedence, with the reason of each that is off. A
   * skill of another space, or one that the owner has on for other bots, is not there: nobody hears of it.
   */
  async #all(bot: string, space: string, settings: SkillSettings): Promise<Seen[]> {
    const lists = await Promise.all(this.#sources.map((s) => s.list(bot)));
    const ships = new Set(lists.flat().flatMap((s) => (s.origin === 'builtin' ? [s.name] : [])));
    return lists
      .flat()
      .map((skill, i) => ({ skill, i }))
      .sort((a, b) => ORDER.indexOf(a.skill.origin) - ORDER.indexOf(b.skill.origin) || a.i - b.i)
      .filter(({ skill }) => isFor(skill, { bot, space, settings }))
      .map(({ skill }) => {
        this.#botOf.set(skill, bot);
        const whole = isImported(skill) && ships.has(skill.name);
        return { skill, off: this.#why(skill, settings), whole };
      });
  }
  #why(s: ListedSkill, settings: SkillSettings): OffReason | null {
    if (s.origin === 'builtin' && this.#pinned.get(s.qualifiedName) !== s.digest) return 'changed';
    return whyOff(s, settings);
  }

  /** One of each name: the first that is on. One that is off hides none behind it. */
  async #on(bot: string, space: string): Promise<{ skills: ListedSkill[]; settings: SkillSettings }> {
    const settings = this.settings();
    const names = new Set<string>();
    const skills = (await this.#all(bot, space, settings)).flatMap(({ skill, off, whole }) => {
      // Whoever reads the index or looks for a skill sees it first, long before somebody loads it.
      if (off === 'changed') this.#tellChanged(skill, null);
      if (off !== null || whole || names.has(skill.name)) return [];
      names.add(skill.name);
      return [skill];
    });
    return { skills, settings };
  }

  async listFor(bot: string, space: string): Promise<ListedSkill[]> {
    return (await this.#on(bot, space)).skills;
  }

  /** The part of the prompt. A skill that only the owner calls is not in it. */
  async index(bot: string, space: string): Promise<string> {
    const { skills, settings } = await this.#on(bot, space);
    const uses = this.#o.store().readTx((r) => usesOf(r, this.#o.clock.now()));
    return indexText(
      skills
        .filter((s) => s.onlyByName !== true)
        .map((s) => entryOf(s, lineOf(s, settings), uses.get(s.key)?.count ?? 0)),
    );
  }

  async find(bot: string, space: string, said: string): Promise<Finding[]> {
    return (await this.hear(bot, space, said, () => false)).found;
  }

  /** What the words of the owner ask for, and with their lines the nearest of those that `lack` one in the index. */
  async hear(
    bot: string,
    space: string,
    said: string,
    lack: (name: string) => boolean,
  ): Promise<{ found: Finding[]; others: { name: string; line: string }[] }> {
    if (said.trim() === '') return { found: [], others: [] };
    const { skills, settings } = await this.#on(bot, space);
    const called = skills
      .filter((s) => s.onlyByName === true && isCalled(said, s.name))
      .map(({ name }) => ({ name, named: true }));
    const free = skills.filter((s) => s.onlyByName !== true);
    const all = free.map((s) => findable(s, settings));
    const { similar, clock, failed } = this.#o;
    const near = await nearness({ similar: similar(), clock, failed }, said, all);
    const meant = findSkills(said, all, near);
    const found = [...called, ...meant.filter((f) => called.length === 0 || f.named)];
    const lines = new Map(free.filter((s) => lack(s.name)).map((s) => [s.name, lineOf(s, settings)]));
    const others =
      lines.size === 0 || found.some((f) => f.named)
        ? []
        : closest(said, all, near, all.length)
            .flatMap((name) => {
              const line = lines.get(name);
              return line === undefined ? [] : [{ name, line }];
            })
            .slice(0, MOST_OTHERS);
    return { found, others };
  }

  /**
   * Hands over what the skills of all bots say, so that it is known before somebody asks. `soon`: one was just saved or
   * switched on. One that is off is not found, so it is left out.
   */
  async learn(o: { soon: boolean }): Promise<void> {
    const similar = this.#o.similar();
    if (similar === null) return;
    const settings = this.settings();
    const bots = this.#o.bots();
    const lists = await Promise.all(
      this.#sources.flatMap((s) => (s === this.own ? bots : bots.slice(0, 1)).map((bot) => s.list(bot))),
    );
    const on = lists.flat().filter((s) => s.onlyByName !== true && this.#why(s, settings) === null);
    similar.know(textsOf(on.map((s) => findable(s, settings))), { ...o, talk: EVERYDAY });
  }

  async resolve(bot: string, space: string, name: string): Promise<ListedSkill> {
    // "Inbox clean-up" is said for `inbox-clean-up`.
    const wanted = plain(name.trim().replace(/^\//, '')).replace(/\s+/g, '-');
    const all = await this.#all(bot, space, this.settings());
    const hits = all.filter((s) => isNamed(s, wanted));
    const on = hits.find((h) => h.off === null);
    if (on !== undefined) return on.skill;
    const [first] = hits;
    if (first === undefined) throw noSuch(name, wanted, all);
    if (first.off === 'changed') throw this.#changed(first.skill);
    throw new XinuError(
      'not_found',
      `the skill ${first.skill.qualifiedName} is off: ${WHY[first.off ?? 'not_enabled']}`,
    );
  }

  /** The refusal of a skill whose bytes are not the pinned ones. The caller tells the owner with `raise`. */
  #changed(skill: ListedSkill): SkillChanged {
    return new SkillChanged(skill, `the skill ${skill.qualifiedName} was not loaded: ${WHY.changed}`);
  }
  raise(e: SkillChanged, runId: string): void {
    this.#tellChanged(e.skill, runId);
  }
  #tellChanged(skill: ListedSkill, runId: string | null): void {
    const which = `${skill.key} ${skill.digest}`;
    if (this.#told.has(which)) return;
    if (this.#o.store().tx((t) => this.#o.tell(t, skill, runId))) this.#told.add(which);
  }

  async materialise(
    ref: SkillRef,
    runId: string,
    pinned?: { task: TaskJson; space: string },
  ): Promise<Loaded> {
    const { skill, files, bot } = await this.#read(ref);
    if (pinned === undefined) return this.#take(skill, files, runId);
    // The body and both files in the workspace must describe the same version as the run's rules.
    const saved = new Map(
      filesOf(bot, pinned.task, pinned.space).map((f) => [
        f.path.split('/').at(-1) ?? '',
        Buffer.from(f.text ?? ''),
      ]),
    );
    return this.#take(skill, saved, runId);
  }
  /**
   * All of a skill with its programs, for the bot's own Mac (L28b). It is on, so the owner's word is about these very bytes,
   * and there they reach nothing of the owner's. Nothing of it is copied for a run here.
   */
  async whole(bot: string, space: string, name: string): Promise<{ skill: ListedSkill; files: SkillFiles }> {
    const { skill, files } = await this.#read(await this.resolve(bot, space, name));
    return { skill, files };
  }

  async #read(ref: SkillRef): Promise<{ skill: ListedSkill; files: SkillFiles; bot: string }> {
    const skill = ref as ListedSkill;
    const source = this.#sources.find((s) => s.origin === skill.origin);
    const bot = this.#botOf.get(ref);
    if (source === undefined || bot === undefined)
      throw new XinuError('not_found', `the skill ${ref.qualifiedName} is not from this library`);
    const files = await source.read(skill, bot);
    requireSize(
      files.size,
      [...files.values()].reduce((n, d) => n + d.byteLength, 0),
    );
    if (digestOf(files) !== skill.digest) {
      if (skill.origin === 'bot' || skill.origin === 'shared')
        throw new XinuError('conflict', `the skill ${ref.qualifiedName} was changed just now; load it again`);
      this.#o.builtin.forget(skill);
      this.#o.external.forget(skill);
      throw this.#changed(skill);
    }
    return { skill, files, bot };
  }

  async #take(skill: ListedSkill, files: SkillFiles, runId: string): Promise<Loaded> {
    const allowed = this.#o.store().readTx((r) => ({ settings: settingsOf(r), scripts: allowedScripts(r) }));
    const blocked = scriptsIn(files).filter(
      (path) => !mayCopy(skill, allowed, path, sha256(files.get(path) ?? new Uint8Array())),
    );
    const copied = new Map([...files].filter(([path]) => !blocked.includes(path)));
    const root = rootOf(skill.qualifiedName);
    await copySkill(this.#o.workspaces(), runId, {
      ...{ root, files: copied, labels: skill.labels },
      origin: skill.trusted ? (skill.origin === 'builtin' ? 'system' : 'owner') : 'untrusted',
    });
    this.#o.store().tx((t) => {
      const now = this.#o.clock.now();
      noteUse(t, skill.key, now);
      // What was loaded and then corrected is found by it (L27b).
      t.prepare('INSERT OR IGNORE INTO skill_loads (run_id, skill, created_at) VALUES (?, ?, ?)').run([
        ...[runId, skill.key, now],
      ]);
    });
    const { body, hidden } = readSkill(new TextDecoder().decode(files.get(SKILL_FILE)));
    return {
      ...{ body: cutBody(body), root, blockedScripts: blocked, truncated: body.length > MAX_BODY, hidden },
      files: [...copied.keys()].sort(),
    };
  }

  async show(bot: string, space: string, name: string): Promise<SkillFacts> {
    const wanted = plain(name.trim().replace(/^\//, ''));
    const settings = this.settings();
    const all = await this.#all(bot, space, settings);
    const hits = all.filter((s) => isNamed(s, wanted));
    const hit = hits.find((h) => h.off === null) ?? hits[0];
    if (hit === undefined) throw noSuch(name, wanted, all);
    const { skill } = hit;
    const state = (await this.states(bot, space)).find((s) => s.qualifiedName === skill.qualifiedName);
    if (state === undefined) throw new XinuError('conflict', 'the skill was changed just now; ask again');
    return {
      ...state,
      ...{ trusted: skill.trusted, vouched: isVouched(skill, settings), files: skill.files },
      ...{ scripts: skill.scripts.length, hidden: skill.hidden },
    };
  }

  async states(bot: string, space: string): Promise<SkillState[]> {
    const settings = this.settings();
    const uses = this.#o.store().readTx((r) => usesOf(r, this.#o.clock.now()));
    const names = new Set<string>();
    const good = (await this.#all(bot, space, settings)).map(({ skill, off, whole }): SkillState => {
      const hidden = off === null && (whole || names.has(skill.name));
      if (off === null && !whole) names.add(skill.name);
      const used = uses.get(skill.key);
      const reason =
        off !== null
          ? WHY[off]
          : hidden
            ? 'another one of this name comes first; it is loaded by its whole name'
            : null;
      return {
        ...{ qualifiedName: skill.qualifiedName, line: lineOf(skill, settings), enabled: off === null },
        ...{ digest: skill.digest, uses30d: used?.count ?? 0 },
        ...(reason === null ? {} : { reason }),
        ...(used === undefined ? {} : { lastUsedAt: used.lastAt }),
      };
    });
    const broken = await Promise.all(this.#sources.map(async (s) => (await s.broken?.(bot)) ?? []));
    return [
      ...good,
      ...broken.flat().flatMap((b) => {
        const told = this.#toldHere(b, bot, space);
        return told === null ? [] : [{ ...told, ...{ line: '', enabled: false, digest: '', uses30d: 0 } }];
      }),
    ];
  }

  /**
   * What is said here of a folder that is no skill. One that names another space is not there. Where nobody can tell of
   * which space it is, the reason is told and its name is not.
   */
  #toldHere(b: BrokenSkill, bot: string, space: string): { qualifiedName: string; reason: string } | null {
    const { qualifiedName, problem: reason, spaces = 'all' } = b;
    const works = qualifiedName.startsWith('bot:')
      ? this.#o.store().readTx((r) => this.#o.worksIn(r, bot))
      : null;
    if (shownIn(spaces, works)?.includes(space) ?? true) return { qualifiedName, reason };
    if (spaces !== 'unsure') return null;
    const [origin = ''] = qualifiedName.split(':');
    return { qualifiedName: `${origin}:?`, reason: `${reason}. ${UNNAMED}` };
  }

  /** Refuses a setting that the owner could not mean: one too many, or a yes to words that they were not shown. */
  checkChange(t: Tx, { key, value }: ChangedItem, all: readonly ChangedItem[]): void {
    checkSetting(key, value);
    const bot = /^skill:bot\/([^:]+):/.exec(key)?.[1];
    const own = bot !== undefined || key.startsWith('skill:shared:');
    if (!own) return;
    const script = scriptIn(key);
    if (script !== null) {
      if (value !== null) this.#requirePresent(t, script);
      return;
    }
    const before = settingsOf(t);
    const after = new Map(before);
    for (const i of all)
      if (i.value === null) after.delete(i.key);
      else if (i.key.startsWith(SKILL_KEY))
        after.set(i.key, { value: settingIn(i.value), trust: 'in_force', since: 0 });
    const view = this.#o.home().view(t);
    if (bot !== undefined) this.requireRoom(t, bot, { was: view, is: view, before, after });
    const vouched = after.get(key)?.value?.vouched;
    if (vouched === undefined) return;
    const found = (bot === undefined ? this.shared : this.own).in(t, bot ?? '', view, before);
    const skill = found.find((s): s is ListedSkill => !isBroken(s) && s.key === key);
    if (skill?.digest !== vouched)
      throw new XinuError('conflict', 'the skill is not the one that was on the sheet', { field: 'vouched' });
    if (!hidesNothing(skill.hidden))
      throw new XinuError(
        'invalid_argument',
        'the skill holds characters or comments that nobody sees on a screen, so its text cannot count as yours',
        { field: 'vouched' },
      );
  }
  /** The owner allows the bytes that are there, and none that somebody puts there later. */
  #requirePresent(t: Tx, { skill, path, digest }: { skill: string; path: string; digest: string }): void {
    const [, bot, name = ''] = /^skill:(?:bot\/([^:]+)|shared):(.+)$/.exec(skill) ?? [];
    const root = bot === undefined ? 'skills' : `bots/${bot}/skills`;
    const text = this.#o.home().view(t)?.read(`${root}/${name}/${path}`) ?? null;
    if (text === null || sha256(Buffer.from(text)) !== digest)
      throw new XinuError('conflict', 'the script is not the one that was on the sheet', { field: 'key' });
  }
  /** Throws when a bot has as many skills of its own on as it may. */
  requireSpare(r: Reader, bot: string, view: HomeView | null): void {
    const settings = settingsOf(r);
    const on = this.ownOn(r, bot, view, settings);
    if (on.length >= MAX_OWN) throw this.#tooMany(r, bot, on);
  }
  #tooMany(r: Reader, bot: string, among: readonly ListedSkill[]): XinuError {
    const uses = usesOf(r, this.#o.clock.now());
    const [least] = [...among].sort(
      (a, b) => (uses.get(a.key)?.count ?? 0) - (uses.get(b.key)?.count ?? 0) || (a.name < b.name ? -1 : 1),
    );
    return new XinuError(
      'invalid_argument',
      `${bot} has ${MAX_OWN} skills of its own that are on, and more would not be found. Switch one off first` +
        (least === undefined ? '.' : `, such as ${least.name}, which was used least.`),
    );
  }
  /** Throws when a bot would have more skills of its own on than it may, and more than it had. */
  requireRoom(
    t: Tx,
    bot: string,
    o: { was: HomeView | null; is: HomeView | null; before: SkillSettings; after: SkillSettings },
  ): void {
    const on = this.ownOn(t, bot, o.is, o.after);
    if (on.length <= MAX_OWN || on.length <= this.ownOn(t, bot, o.was, o.before).length) return;
    const had = new Set(this.ownOn(t, bot, o.was, o.before).map((s) => s.name));
    throw this.#tooMany(
      t,
      bot,
      on.filter((s) => had.has(s.name)),
    );
  }

  /** The skills of its own that a bot has on, in one state of `home/` and with these settings. */
  ownOn(r: Reader, bot: string, view: HomeView | null, settings = settingsOf(r)): ListedSkill[] {
    return this.own.in(r, bot, view, settings).flatMap((s) => {
      return !isBroken(s) && isOnFor(s, bot, settings) && whyOff(s, settings) === null ? [s] : [];
    });
  }
}

/** The owner's own line for a skill of somebody else is as good as a description. */
function findable(s: ListedSkill, settings: SkillSettings): Findable {
  if (s.trusted) return s;
  const line = lineOf(s, settings);
  const about = { ...s.about, description: line };
  return { name: s.name, about, ownersLine: line === s.line ? '' : line };
}
const isNamed = ({ skill, whole }: Seen, wanted: string): boolean =>
  skill.qualifiedName === wanted || (!whole && skill.name === wanted);
const isFor = (s: ListedSkill, o: { bot: string; space: string; settings: SkillSettings }): boolean =>
  isOnFor(s, o.bot, o.settings) && (s.spaces.length === 0 || s.spaces.includes(o.space));

/** Thrown by `resolve` and `materialise` for a skill that somebody changed. */
export class SkillChanged extends XinuError {
  readonly skill: ListedSkill;
  constructor(skill: ListedSkill, message: string) {
    super('conflict', message);
    this.skill = skill;
  }
}

/** One plain word is a name only behind a slash. "Inbox clean-up" is one as it stands. */
const isCalled = (said: string, name: string): boolean => {
  const form = name.includes('-') ? `/?${name.replaceAll('-', '[- ]')}` : `/${name}`;
  return new RegExp(`(?:^|[^\\w/-])${form}(?![\\w-])`).test(plain(said));
};

/** A name as the model gave it, without what could be a text of its own. */
const shown = (name: string): string => `"${name.replace(/[^\w:/ -]/g, '').slice(0, 80)}"`;
/** With the names that come near, or those that there are. Who wrote a skill has also named it. */
function noSuch(name: string, wanted: string, all: readonly Seen[]): XinuError {
  const on = all.flatMap(({ skill, off }) => (off === null ? [skill] : []));
  const names = [...new Set(on.map((s) => s.name))];
  const parts = wanted.replace(/^.*:/, '').split('-');
  const close = names.filter(
    (n) => isMisspelt(n, wanted) || n.split('-').some((p) => p.length > 3 && parts.includes(p)),
  );
  const list = (close.length > 0 ? close : names).slice(0, 10);
  const near = list.length === 0 ? '' : `. ${close.length > 0 ? 'Perhaps' : 'There are'} ${list.join(', ')}`;
  const e = new XinuError('not_found', `there is no skill ${shown(name)}${near}`);
  const theirs = on.filter((s) => !s.trusted && list.includes(s.name));
  return theirs.length === 0 ? e : new Quoted(e, theirs.map((s) => s.labels).reduce(unionLabels));
}

function cutBody(body: string): string {
  if (body.length <= MAX_BODY) return body;
  const head = headOf(body, MAX_BODY);
  const end = head.lastIndexOf('\n');
  return end > 0 ? head.slice(0, end) : head;
}
