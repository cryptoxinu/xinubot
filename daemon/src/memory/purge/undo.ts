import type { JsonObject } from '@xinu/proto';
import { type Document, visit } from 'yaml';
import { readBot, withRights, writeBot } from '../../bots/bot-file.ts';
import type { HomeFile, HomeRepo } from '../../bots/home-repo.ts';
import { XinuError } from '../../errors.ts';
import { NotPlain, plainDocument } from '../../plain-yaml.ts';
import { skillOf, taskIn, wordsOf } from '../../tasks/purge.ts';
import { readTask } from '../../tasks/schema/check.ts';
import type { TaskJson } from '../../tasks/schema/types.ts';
import { spaceIn, textOf } from '../../tasks/teach/files.ts';
import type { Reader } from '../types.ts';
import { type Commit, signedSkills } from './skill-words.ts';
import { type Value, isRecord, rebased, same } from './undo-merge.ts';

/** What somebody has to be able to read afterwards. Whole lines are never cut out of it (CHANGES 802). */
const TYPED = /^bots\/([^/]+)\/(?:BOT\.yaml|skills\/[^/]+\/.+)$/u;
const BOT = /^bots\/([^/]+)\/BOT\.yaml$/u;
const TASK = /^bots\/[^/]+\/skills\/[^/]+\/task\.json$/u;
/** Who writes to `home/` in the name of a purge. */
export const PURGE = { kind: 'system', job: 'purge' } as const;
/** The same in `home_changes.actor`. */
export const BY_PURGE = `${PURGE.kind}:${PURGE.job}`;

/**
 * A file with fields, or the folder of a task, in which changes of an account are undone: each version as it would be
 * without them. A field goes back to the value that it had; one that the owner has set since stays as they set it.
 */
export interface Undone {
  at: string;
  /** Nobody else has made anything of it, so it goes with every version. Only a task can. */
  whole: boolean;
  /** What a version of a file says now. Null: it goes. Undefined: this file has no fields, and goes by its lines. */
  says(path: string, text: string): string | null | undefined;
  /** What the changes had brought and that stands there no more. */
  gone: string[];
  /** The ids of a task. */
  ids: string[];
}
interface Step {
  /** As the file was and is. */
  was: string | null;
  is: string | null;
  theirs: boolean;
  /** The owner has signed all of it as it stands. */
  signed: boolean;
  /** The change takes another one back. */
  reverts: boolean;
}

/** `undo`: the ids of the changes that go. A history that was written anew keeps them. */
export function undoneBy(
  r: Reader,
  home: Pick<HomeRepo, 'sides'>,
  undo: readonly string[],
): { units: Undone[]; unitOf: (path: string) => Undone | undefined } {
  const theirs = new Set(undo);
  const changes = changesOfTyped(r);
  const folders = new Set(
    changes.flatMap((c) => c.paths.flatMap((p) => (TASK.test(p) ? (skillOf(p) ?? []) : []))),
  );
  const placeOf = (path: string): string | null => {
    const folder = skillOf(path);
    return BOT.test(path) ? path : folder !== null && folders.has(folder) ? folder : null;
  };
  const touched = new Map<string, typeof changes>();
  for (const c of changes)
    for (const at of new Set(c.paths.flatMap((p) => placeOf(p) ?? []))) {
      touched.set(at, [...(touched.get(at) ?? []), c]);
    }
  const units = [...touched].flatMap(([at, some]) => {
    // In a history that was written anew a change can be there that changes nothing any more.
    const all = some.filter((c) => {
      const { before, after } = home.sides(r, c.commit);
      return c.paths.some((p) => placeOf(p) === at && (before?.read(p) ?? null) !== after.read(p));
    });
    if (!all.some((c) => theirs.has(c.changeId))) return [];
    const [, slug] = BOT.exec(at) ?? [];
    const signed =
      slug === undefined ? signedSkills(r, home, [`${at}/task.json`], all).commits : new Set<string>();
    const unit = slug === undefined ? new TaskUnit(at) : new BotUnit(at, slug);
    for (const c of all) {
      const { before, after } = home.sides(r, c.commit);
      unit.step((path) => ({
        ...{ was: before?.read(path) ?? null, is: after.read(path), theirs: theirs.has(c.changeId) },
        ...{ signed: signed.has(c.commit), reverts: c.reverts },
      }));
    }
    unit.end();
    return [unit];
  });
  const byPlace = new Map<string, Undone>(units.map((u) => [u.at, u]));
  return { units, unitOf: (path) => byPlace.get(placeOf(path) ?? '') };
}
/** The files in force that say something else without these changes. */
export function filesUndone(
  r: Reader,
  home: Pick<HomeRepo, 'sides' | 'view'>,
  undo: readonly string[],
): HomeFile[] {
  const view = home.view(r);
  if (view === null || undo.length === 0) return [];
  return undoneBy(r, home, undo).units.flatMap((u) =>
    (u.whole ? [] : u instanceof BotUnit ? [u.at] : view.list(u.at)).flatMap((path) => {
      const now = view.read(path);
      const text = now === null ? undefined : u.says(path, now);
      return text === undefined || text === now ? [] : [{ path, text }];
    }),
  );
}

interface Changed extends Commit {
  changeId: string;
  reverts: boolean;
}
function changesOfTyped(r: Reader): Changed[] {
  const rows = r
    .prepare(
      `SELECT c.change_id, c.commit_id, c.reverts, p.path FROM home_changes c JOIN home_paths p ON p.n = c.n
       WHERE p.path GLOB 'bots/*/BOT.yaml' OR p.path GLOB 'bots/*/skills/*' ORDER BY c.n`,
    )
    .all();
  const found = new Map<string, Changed>();
  for (const x of rows) {
    const [changeId, path] = [String(x['change_id']), String(x['path'])];
    if (!TYPED.test(path)) continue;
    const c = found.get(changeId) ?? {
      ...{ changeId, commit: String(x['commit_id']), paths: [], reverts: x['reverts'] !== null },
    };
    c.paths.push(path);
    found.set(changeId, c);
  }
  return [...found.values()];
}
const lost = (put: ReadonlySet<string>, now: readonly string[]): string[] => {
  const left = new Set(now);
  return [...put].filter((text) => !left.has(text));
};

// -- BOT.yaml

/** Copies of what the owner has signed: the policy says them, and a purge changes none of it. */
const RIGHTS = new Set(['spaces', 'primary', 'archived', 'mode', 'tools', 'peers_readable']);
const LONGEST_NAME = 40;
/** The document of a file; null for one that cannot be read, as an old version may be. */
function documentIn(text: string | null): Document | null {
  try {
    return text === null ? null : plainDocument(text).doc;
  } catch (e) {
    if (e instanceof NotPlain) return null;
    throw e;
  }
}
const fieldsOf = (text: string | null): JsonObject => {
  const all: unknown = documentIn(text)?.toJS();
  return Object.fromEntries(Object.entries(isRecord(all) ? all : {}).filter(([key]) => !RIGHTS.has(key)));
};

/** What other places say of a bot: the space index has its role. */
function wordsOfBot(text: string | null): string[] {
  const { name, role } = fieldsOf(text);
  return [name, role].filter((x) => typeof x === 'string');
}

class BotUnit implements Undone {
  readonly at: string;
  readonly whole = false;
  readonly ids = [];
  gone: string[] = [];
  readonly #slug: string;
  readonly #said = new Map<string, string>();
  readonly #put = new Set<string>();
  readonly #remarks = new Set<string>();
  /** What the file held last, and what it says without the changes that go. */
  #last: string | null = null;
  #clean: string | null = null;

  constructor(at: string, slug: string) {
    [this.at, this.#slug] = [at, slug];
  }

  step(sideOf: (path: string) => Step): void {
    const { was, is, theirs, reverts } = sideOf(this.at);
    if (is !== null) {
      if (theirs) this.#note(was, is);
      const known = reverts ? this.#said.get(is) : undefined;
      this.#clean = known ?? (theirs ? this.#withRightsOf(this.#clean, is) : this.#rebased(was, is));
      this.#said.set(is, this.#clean);
    } else this.#clean = null;
    this.#last = is;
  }
  end(): void {
    this.gone = lost(this.#put, wordsOfBot(this.#clean));
  }
  says(path: string, text: string): string | undefined {
    if (path !== this.at) return undefined;
    // A version that none of our changes has made was written by hand, on what stood there.
    return this.#said.get(text) ?? this.#rebased(this.#last, text);
  }

  #note(was: string | null, is: string): void {
    const [words, remarks] = [new Set(wordsOfBot(was)), new Set(remarksIn(was))];
    for (const text of wordsOfBot(is)) if (!words.has(text)) this.#put.add(text);
    for (const text of remarksIn(is)) if (!remarks.has(text)) this.#remarks.add(text);
  }
  /** The file without what goes, or that of a bot of which nothing is known, with the rights that stand in this one. */
  #withRightsOf(clean: string | null, is: string): string {
    const name = [...this.#slug].slice(0, LONGEST_NAME).join('');
    try {
      const { says, file } = readBot(is);
      return withRights(clean ?? writeBot({ name }, says), { rights: says, archived: file.archived });
    } catch (e) {
      if (e instanceof XinuError) return clean ?? `name: ${JSON.stringify(name)}\n`;
      throw e;
    }
  }
  /** What was changed between the two, on the file without what goes. */
  #rebased(was: string | null, is: string): string {
    const clean = this.#clean;
    if (clean === null || was === clean || is === clean) return is;
    try {
      const { doc } = plainDocument(is);
      const [there, wanted] = [fieldsOf(is), rebased(fieldsOf(was), fieldsOf(is), fieldsOf(clean), false)];
      const fields = isRecord(wanted) ? wanted : {};
      for (const key of new Set([...Object.keys(there), ...Object.keys(fields)])) {
        if (same(there[key], fields[key])) continue;
        if (fields[key] === undefined) doc.delete(key);
        else doc.set(key, doc.createNode(fields[key]));
      }
      withoutRemarks(doc, this.#remarks);
      const text = doc.toString({ lineWidth: 0 });
      readBot(text);
      return text;
    } catch (e) {
      if (!(e instanceof XinuError) && !(e instanceof NotPlain)) throw e;
      return this.#withRightsOf(null, is);
    }
  }
}
interface Remarked {
  comment?: string | null | undefined;
  commentBefore?: string | null | undefined;
}
const linesOf = (text: string | null | undefined): string[] => text?.split('\n') ?? [];
/** Every place of a file that can hold a comment. */
function remarked(doc: Document): Remarked[] {
  const found: Remarked[] = [doc];
  visit(doc, { Node: (_, node) => void found.push(node) });
  return found;
}
function remarksIn(text: string | null): string[] {
  const doc = documentIn(text);
  return (doc === null ? [] : remarked(doc))
    .flatMap((x) => [...linesOf(x.commentBefore), ...linesOf(x.comment)])
    .map((line) => line.trim())
    .filter((line) => line !== '');
}
function withoutRemarks(doc: Document, gone: ReadonlySet<string>): void {
  const left = (text: string | null | undefined): string | null => {
    const lines = linesOf(text).filter((line) => !gone.has(line.trim()));
    return lines.length === 0 ? null : lines.join('\n');
  };
  if (gone.size === 0) return;
  for (const x of remarked(doc)) {
    if (x.commentBefore != null) x.commentBefore = left(x.commentBefore);
    if (x.comment != null) x.comment = left(x.comment);
  }
}

// -- A task

const NAMELESS = { title: 'A task', when: 'When I ask for it.' };
const asJson = (task: TaskJson): JsonObject => task as unknown as JsonObject;

/** A task again, out of what is left of one: its form, and what holds it together, is that of `is`. */
function completed(left: Value, is: TaskJson): TaskJson {
  const part = (isRecord(left) ? left : {}) as Partial<TaskJson>;
  const whole = (p: Partial<TaskJson>): TaskJson => {
    const sources = p.sources ?? [];
    const known = new Set(sources.map((s) => s.id));
    return {
      ...{ v: 1, id: is.id, name: is.name, title: p.title ?? NAMELESS.title, when: p.when ?? NAMELESS.when },
      ...{ notFor: p.notFor ?? [], inputs: p.inputs ?? [], sources },
      steps: (p.steps ?? []).map(({ source, ...s }, i) => ({
        ...{ ...s, n: i + 1 },
        ...(source === undefined || !known.has(source) ? {} : { source }),
      })),
      ...{ exact: p.exact ?? is.exact, rules: p.rules ?? [] },
      result: { ...p.result, form: p.result?.form ?? is.result.form },
      ...(p.tool === undefined ? {} : { tool: p.tool }),
      ...{ madeBy: is.madeBy, taughtAt: is.taughtAt },
    };
  };
  const task = whole(part);
  try {
    return readTask(fileOf(task));
  } catch (e) {
    if (e instanceof XinuError) return whole({});
    throw e;
  }
}
const wordsIn = (task: TaskJson | null): string[] =>
  task === null
    ? []
    : [
        ...[...wordsOf(task), ...task.notFor, ...task.sources.map((s) => s.label)],
        ...task.inputs.flatMap((i) => [
          ...[i.name, ...(i.choices ?? [])],
          ...(i.assume === undefined ? [] : [i.assume.words]),
        ]),
      ];
const fileOf = (task: TaskJson): string => `${JSON.stringify(task, null, 2)}\n`;

class TaskUnit implements Undone {
  readonly at: string;
  gone: string[] = [];
  readonly #json: string;
  readonly #text: string;
  readonly #said = new Map<string, TaskJson | null>();
  /** Of each text that was made of a task, that task and its file. */
  readonly #madeOf = new Map<string, { task: TaskJson; json: string }>();
  readonly #put = new Set<string>();
  readonly #ids = new Set<string>();
  #isOthers = false;
  #last: TaskJson | null = null;
  #clean: TaskJson | null = null;

  constructor(at: string) {
    [this.at, this.#json, this.#text] = [at, `${at}/task.json`, `${at}/SKILL.md`];
  }
  get whole(): boolean {
    return !this.#isOthers;
  }
  get ids(): string[] {
    return [...this.#ids];
  }

  step(sideOf: (path: string) => Step): void {
    const { was, is, theirs, signed, reverts } = sideOf(this.#json);
    const read = (text: string | null): TaskJson | null => (text === null ? null : taskIn(this.#json, text));
    const [old, now] = [read(was), read(is)];
    const text = sideOf(this.#text).is;
    const known = reverts && is !== null ? this.#said.get(is) : undefined;
    if (now === null) this.#clean = null;
    else if (signed) this.#clean = now;
    else if (known !== undefined) this.#clean = known;
    else if (!theirs) this.#clean = this.#rebased(old, now);
    if (theirs && now !== null) {
      const before = new Set(wordsIn(old));
      for (const words of wordsIn(now)) if (!before.has(words)) this.#put.add(words);
    }
    // One that is taken away, or only comes back, is not made into anything.
    if (this.#clean !== null || (!theirs && now === null && text !== null)) this.#isOthers = true;
    if (now !== null) this.#ids.add(now.id);
    if (is !== null) this.#said.set(is, this.#clean);
    if (now !== null && is !== null && text !== null && text === textOf(now, spaceIn(text) ?? ''))
      this.#madeOf.set(text, { task: now, json: is });
    this.#last = now;
  }
  end(): void {
    this.gone = lost(this.#put, wordsIn(this.#clean));
  }
  says(path: string, text: string): string | null | undefined {
    if (path === this.#json) {
      const now = taskIn(path, text);
      const clean = this.#said.get(text) ?? (this.#said.has(text) || now === null ? null : this.#byHand(now));
      if (clean === null) return null;
      return now !== null && same(asJson(clean), asJson(now)) ? text : fileOf(clean);
    }
    const from = path === this.#text ? this.#madeOf.get(text) : undefined;
    if (from === undefined) return undefined;
    const clean = this.#said.get(from.json) ?? null;
    if (clean === null) return null;
    return same(asJson(clean), asJson(from.task)) ? text : textOf(clean, spaceIn(text) ?? '');
  }

  /** A version that none of our changes has made was written by hand, on what stood there. */
  #byHand(now: TaskJson): TaskJson | null {
    return this.#clean === null ? null : this.#rebased(this.#last, now);
  }
  #rebased(was: TaskJson | null, is: TaskJson): TaskJson {
    const clean = this.#clean;
    if (was === null && clean === null) return is;
    if (
      clean !== null &&
      ((was !== null && same(asJson(was), asJson(clean))) || same(asJson(is), asJson(clean)))
    )
      return is;
    const [old, now] = [was === null ? undefined : asJson(was), asJson(is)];
    return completed(rebased(old, now, clean === null ? undefined : asJson(clean), true), is);
  }
}
