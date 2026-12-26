import type { Origin } from '@xinu/proto';
import { requireSeeded } from '../bots/edits.ts';
import type { Actor, HomeRepo, HomeView } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { primaryOf } from '../policy/settings.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { readSchema, writeSchema } from './schema.ts';
import type { Schema, Template } from './types.ts';

export const pathOf = (space: string, slug: string): string => `spaces/${space}/trackers/${slug}.yaml`;
const PATH = /^spaces\/([^/]+)\/trackers\/([^/]+)\.yaml$/;
/** Who may write in a template is named by its part and not by its name. */
const PRIMARY = 'primary';

export interface FileParts {
  home: () => HomeRepo;
  clock: Clock;
  log: () => Logger;
  templates: readonly Template[];
}

/** The files of the trackers. The rows of `collections` are what they say, so that a query reads no file. */
export class TrackerFiles {
  readonly #p: FileParts;
  /** The change of rows that is making a tracker right now. */
  #making: string | null = null;
  constructor(p: FileParts) {
    this.#p = p;
  }

  /** After each commit, in its transaction. */
  changed(t: Tx, paths: readonly string[], origin: Origin): void {
    const mine = paths.filter((path) => PATH.test(path));
    if (mine.length === 0) return;
    const view = this.#p.home().view(t);
    for (const path of mine) this.#load(t, view, path, origin);
  }

  /** At start, and after words were deleted from the history: what stands in the files is in force. */
  loadAll(t: Tx): void {
    const home = this.#p.home();
    const view = home.view(t);
    if (view === null) return;
    const there = new Set(view.list('spaces/').filter((path) => PATH.test(path)));
    for (const path of there) this.#load(t, view, path, home.lastChange(t, path)?.origin ?? 'untrusted');
    for (const row of t.prepare('SELECT space, slug FROM collections').all()) {
      const [space, slug] = [String(row['space']), String(row['slug'])];
      if (!there.has(pathOf(space, slug))) this.#forget(t, space, slug);
    }
  }

  #load(t: Tx, view: HomeView | null, path: string, origin: Origin): void {
    const [, space = '', slug = ''] = PATH.exec(path) ?? [];
    const text = view?.read(path) ?? null;
    if (text === null) return this.#forget(t, space, slug);
    let schema: Schema;
    try {
      schema = readSchema(text);
    } catch (e) {
      // A text that was changed as words were deleted from it may be no tracker any more. The last one stays (rule 1).
      if (!(e instanceof XinuError)) throw e;
      this.#p.log().error('trackers.unusable_file', e, { path });
      return;
    }
    const { views, ...rest } = schema;
    t.prepare(
      `INSERT INTO collections (space, slug, schema, views, origin, made_by, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (space, slug) DO UPDATE SET schema = ?3, views = ?4, origin = ?5`,
    ).run([
      ...[space, slug, JSON.stringify(rest), JSON.stringify(views), origin, this.#making],
      this.#p.clock.now(),
    ]);
  }
  #forget(t: Tx, space: string, slug: string): void {
    t.prepare('DELETE FROM collections WHERE space = ? AND slug = ?').run([space, slug]);
  }

  /** Puts a tracker in force, or takes its file away. `madeBy`: the change of rows that needed it. */
  put(
    t: Tx,
    w: { space: string; slug: string; schema: Schema | null; actor: Actor; origin: Origin; madeBy?: string },
  ): void {
    const home = this.#p.home();
    requireSeeded(home, t);
    const path = pathOf(w.space, w.slug);
    const isNew = home.view(t)?.read(path) == null;
    this.#making = w.madeBy ?? null;
    try {
      home.commitIn(t, {
        verb: w.schema === null ? 'remove' : isNew ? 'create' : 'edit',
        files: [{ path, text: w.schema === null ? null : writeSchema(w.schema) }],
        ...{ actor: w.actor, origin: w.origin },
      });
    } finally {
      this.#making = null;
    }
  }

  template(slug: string): Template | null {
    return this.#p.templates.find((x) => x.slug === slug) ?? null;
  }
  get templates(): readonly Template[] {
    return this.#p.templates;
  }

  /** The tracker of a template as it is made in a space: with the first bot by its name, and the bot that needs it. */
  schemaFrom(r: Reader, slug: string, bot: string | null): Schema | null {
    const found = this.template(slug);
    if (found === null) return null;
    const { slug: name, when, about, keptBy, ...schema } = found;
    void [name, when, about, keptBy];
    const writers = schema.writers.map((w) => (w === PRIMARY ? primaryOf(r) : w));
    return { ...schema, writers: [...new Set([...writers, ...(bot === null ? [] : [bot])])] };
  }
}
