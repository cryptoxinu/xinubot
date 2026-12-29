import type { Origin } from '@xinu/proto';
import { isNode, isSeq } from 'yaml';
import { requireSeeded } from '../bots/edits.ts';
import type { Actor, HomeRepo, HomeView } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { plainDocument } from '../plain-yaml.ts';
import { primaryOf } from '../policy/settings.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { deleteAimsOf } from './aims/rows.ts';
import { MAX_FIELDS, readSchema, writeSchema } from './schema.ts';
import type { Collection, FieldDef, Schema, Template } from './types.ts';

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
    deleteAimsOf(t, space, slug);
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

  /**
   * The fields that a template has got since this tracker was made. One that once stood in its file, or that has the name
   * of a field of the owner, is none: they took it away, or it is theirs.
   */
  async lacking(space: string, slug: string): Promise<FieldDef[]> {
    const template = this.template(slug);
    const path = pathOf(space, slug);
    const home = this.#p.home();
    const text = template === null ? null : await home.read(path);
    if (template === null || text === null) return [];
    const now = namesIn(text);
    // A file that says no tracker now is left as it is.
    if (now === null) return [];
    const missing = template.fields.filter((f) => !now.has(f.name));
    if (missing.length === 0) return [];
    const known = new Set<string>();
    for await (const v of home.versions(path)) for (const name of namesIn(v.text) ?? []) known.add(name);
    return missing.filter((f) => !known.has(f.name));
  }
  /** Puts such fields behind those that are there. All else in the file stays as the owner has it, also what they noted. */
  complete(t: Tx, c: Collection, fields: readonly FieldDef[]): void {
    const more = fields.filter((f) => !c.schema.fields.some((x) => x.name === f.name));
    if (more.length === 0 || c.schema.fields.length + more.length > MAX_FIELDS) return;
    const home = this.#p.home();
    const path = pathOf(c.space, c.slug);
    const text = home.view(t)?.read(path) ?? null;
    const next = text === null ? null : withFields(text, more);
    if (next === null) return;
    const row = t
      .prepare('SELECT origin FROM collections WHERE space = ? AND slug = ?')
      .get([c.space, c.slug]);
    home.commitIn(t, {
      ...{ verb: 'edit', files: [{ path, text: next }] },
      actor: { kind: 'system', job: 'trackers' },
      // Whose file it is does not change by this.
      origin: String(row?.['origin'] ?? 'untrusted') as Origin,
    });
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

function namesIn(text: string): Set<string> | null {
  try {
    return new Set(readSchema(text).fields.map((f) => f.name));
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
}

const quoted = (all: readonly string[]): string => `[${all.map((x) => JSON.stringify(x)).join(', ')}]`;
const lineOf = ({ name, type, options, also }: FieldDef): string =>
  `{ name: ${name}, type: ${type}${options === undefined ? '' : `, options: ${quoted(options)}`}${also === undefined ? '' : `, also: ${quoted(also)}`} }`;

/**
 * The text of a tracker with these fields as lines behind its last one, and not a sign of the others changed. Null for a
 * list that does not stand in lines, as the owner may have written it: then it stays as it is.
 */
function withFields(text: string, more: readonly FieldDef[]): string | null {
  const list = plainDocument(text).doc.getIn(['fields'], true);
  if (!isSeq(list)) return null;
  const last = list.items.at(-1);
  const [from, to] = isNode(last) ? (last.range ?? []) : [];
  if (from === undefined || to === undefined) return null;
  const mark = /^[ ]*- +$/.exec(text.slice(text.lastIndexOf('\n', from - 1) + 1, from))?.[0];
  if (mark === undefined) return null;
  // Behind its own line, as a note of the owner may stand there. The value of a longer field may end with its line.
  const isEnd = text[to - 1] === '\n';
  const end = isEnd ? to - 1 : text.indexOf('\n', to);
  const [head, tail] = end < 0 ? [text, '\n'] : [text.slice(0, end), text.slice(end)];
  const next = `${head}${more.map((f) => `\n${mark}${lineOf(f)}`).join('')}${tail}`;
  const [was, is] = [namesIn(text), namesIn(next)];
  const isWhole =
    was !== null &&
    is?.size === was.size + more.length &&
    more.every((f) => is.has(f.name) && !was.has(f.name));
  return isWhole ? next : null;
}
