import type { Json, JsonObject, Labels, Origin } from '@xinu/proto';
import { draftOfFiles } from '../bots/file-proposals.ts';
import type { Actor, HomeRepo } from '../bots/home-repo.ts';
import { isSlug } from '../bots/names.ts';
import type { Proposals } from '../bots/proposals.ts';
import type { Roster } from '../bots/roster.ts';
import { aboutOf, remember } from '../capture/behind.ts';
import { isPrivate } from '../capture/private.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { modeOf } from '../policy/settings.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { MOST_PATTERNS } from './capture-form.ts';
import { type TrackerFiles, pathOf } from './files.ts';
import { findCollection, maySee, originIn } from './rows.ts';
import { madeSchema, refuse, writeSchema } from './schema.ts';
import { requireRight } from './store.ts';
import { fits } from './templates.ts';
import type { Collection, FieldDef, Pattern, Schema, ViewDef } from './types.ts';

/** A tracker is for few eyes from now on, and the owner reads that with a way back. */
export const TRACKER_PRIVATE = 'tracker_private';

export interface DefineParts {
  clock: Pick<Clock, 'now'>;
  files: TrackerFiles;
  home: () => HomeRepo;
  roster: () => Roster;
  proposals: () => Pick<Proposals, 'queue'>;
}
export interface Wanted {
  collection: string;
  fields: Json;
  /** Of a log, code makes it. */
  key?: Json;
  protected?: Json;
  views?: Json;
  private?: boolean;
  ends?: Json;
}
export interface Asker {
  bot: string;
  space: string;
  threadId: string;
  runId: string;
  labels: Labels;
  /** What the owner has said in the message that this run answers. Null when nobody did. */
  sentence: string | null;
  /** The change of rows that needs it, whose Undo takes it away again. */
  madeBy?: string;
  /** The sentences that are read with no model from now on: only code says which (rule 54 of L91c). */
  proves?: (s: Schema) => Pattern[];
}
export interface Defined {
  state: 'in_force' | 'pending';
  /** The tracker that is meant for this. Its fields are taken, and those that were asked for are not. */
  template?: string;
  fields?: string[];
  key?: string[];
  /** What has to be known before a row is written. */
  about?: string;
  proposal?: string;
}

/** What a bot asks for: a tracker of its own, or more of one that is there (rules 8 and 40). */
export function define(t: Tx, p: DefineParts, a: Wanted, by: Asker): Defined {
  const slug = a.collection;
  if (!isSlug(slug)) refuse('collection', 'is a name of small letters, digits and -');
  if (modeOf(t, by.bot) === 'read_only')
    throw new XinuError('policy_blocked', 'this bot only reads', { reason: 'read_only' });
  const now = findCollection(t, by.space, slug);
  if (now !== null) return change(t, p, now, a, by);
  // A file that nobody can use, or whose words were deleted, is no free name.
  if (p.home().view(t)?.read(pathOf(by.space, slug)) != null)
    throw new XinuError('conflict', 'this name is taken by a file that is no tracker now', {
      reason: 'taken',
    });

  const meant =
    p.files.template(slug) ??
    (by.sentence === null ? null : (p.files.templates.find((x) => fits(x, by.sentence ?? '')) ?? null));
  if (meant !== null) {
    const there = findCollection(t, by.space, meant.slug);
    if (there !== null) {
      if (!maySee(t, there, by.bot))
        throw new XinuError('conflict', 'another bot keeps this', { reason: 'covered' });
      throw new XinuError('conflict', `the tracker ${meant.slug} is there for this: write the row there`, {
        ...{ reason: 'covered', collection: meant.slug, fields: named(there.schema.fields) },
        key: there.schema.key,
      });
    }
    // Its file comes with its first row (rule 44).
    return {
      ...{ state: 'in_force', template: meant.slug, fields: named(meant.fields), key: meant.key },
      ...(meant.about === undefined ? {} : { about: meant.about }),
    };
  }
  const wanted = madeSchema({ ...asked(a), ...{ writers: [by.bot], private: a.private ?? false } });
  const made: Schema = { ...wanted, private: wanted.private || isForFew(slug, wanted, by.sentence ?? '') };
  const capture = by.proves?.(made) ?? [];
  const schema: Schema = capture.length === 0 ? made : { ...made, capture };
  p.files.put(t, {
    ...{ space: by.space, slug, schema, origin: originOf(by) },
    ...(by.madeBy === undefined ? {} : { madeBy: by.madeBy }),
    actor: { kind: 'bot', bot: by.bot, runId: by.runId },
  });
  return { state: 'in_force' };
}

/** Rule 60 of L91: a tracker of health, money or a child is private however it is made, whatever the bot has asked for. */
const isForFew = (slug: string, { fields }: Pick<Schema, 'fields'>, words: string): boolean =>
  isPrivate([words, slug, ...fields.map((f) => f.name)].join(' '), fields);
/**
 * Until a tracker has a row of an earlier change, nobody knows what a bot has made it for. The owner's file, and one that
 * ships, say it.
 */
function isUndecided(r: Reader, c: Collection, changeId = ''): boolean {
  if (c.schema.private || ['owner', 'system'].includes(originIn(r, c) ?? 'owner')) return false;
  const earlier = r
    .prepare(
      `SELECT 1 AS n FROM records x JOIN record_history h ON h.record_id = x.id AND h.rev = 1
       WHERE x.space = ? AND x.collection = ? AND x.deleted_at IS NULL AND h.change_id IS NOT ? LIMIT 1`,
    )
    .get([c.space, c.slug, changeId]);
  return earlier === undefined;
}
/**
 * The same for what is written into it first, by whoever writes it: the store of the rows asks this before each of them. A
 * list that comes in as one change is looked at row by row.
 */
export function guardFirst(
  t: Tx,
  files: TrackerFiles,
  c: Collection,
  w: { words: readonly string[]; changeId: string; actor: Actor },
): Collection {
  // The words are looked at first: that asks nothing of the database.
  if (c.schema.private || !isForFew(c.slug, c.schema, w.words.join(' '))) return c;
  if (!isUndecided(t, c, w.changeId)) return c;
  setPrivate(t, files, c, { isPrivate: true, actor: w.actor });
  return findCollection(t, c.space, c.slug) ?? c;
}
/** Whose file it is does not change by this. */
export function setPrivate(
  t: Tx,
  files: TrackerFiles,
  c: Collection,
  w: { isPrivate: boolean; actor: Actor },
): void {
  files.put(t, {
    ...{ space: c.space, slug: c.slug, schema: { ...c.schema, private: w.isPrivate } },
    ...{ origin: originIn(t, c) ?? 'untrusted', actor: w.actor },
  });
}

/** Whether one of the fields that are new speaks of health, money or a child, by its name, its type or its choices. */
function addsForFew(old: Schema, next: Schema): boolean {
  const more = next.fields.filter((f) => !old.fields.some((x) => x.name === f.name && x.type === f.type));
  const words = more.flatMap((f) => [f.name, ...(f.also ?? []), ...(f.options ?? [])]);
  return more.length > 0 && isPrivate(words.join(' '), more);
}
/** The rows that are there were seen by every bot until now, so this is never done without a word. */
function tellPrivate(t: Tx, p: DefineParts, c: Collection, by: Asker): void {
  const name = c.slug.charAt(0).toUpperCase() + c.slug.slice(1).replaceAll('-', ' ');
  const cardId = putNotice(t, {
    ...{ code: TRACKER_PRIVATE, actions: ['undo', 'ack'], threadId: by.threadId, runId: by.runId },
    text: `${name} is private from now on, because of what was added to it. Undo shows it to your other bots again.`,
    labels: { ...NONE, private: true, spaces: [c.space], untrusted: originIn(t, c) === 'untrusted' },
  });
  if (cardId !== null) remember(t, { cardId, about: aboutOf(c), now: p.clock.now() });
}

const named = (fields: readonly FieldDef[]): string[] =>
  fields.map((f) => `${f.name}: ${f.type}${f.options === undefined ? '' : ` (${f.options.join(', ')})`}`);
const originOf = (by: Asker): Origin => (by.labels.untrusted ? 'untrusted' : 'agent');
const asked = (a: Wanted): JsonObject => ({
  ...{ fields: a.fields, key: a.key ?? [] },
  ...(a.ends === undefined ? {} : { ends: a.ends }),
  ...(a.protected === undefined ? {} : { protected: a.protected }),
  ...(a.views === undefined ? {} : { views: a.views }),
});

/** New fields and views hold at once. Whatever takes something away, or gives a right, waits for the owner. */
function change(t: Tx, p: DefineParts, now: Collection, a: Wanted, by: Asker): Defined {
  if (!maySee(t, now, by.bot)) throw new XinuError('conflict', 'this name is taken', { reason: 'taken' });
  requireRight(t, now, by.bot);
  const old = now.schema;
  const { writers, owner_only, booking_domains } = old;
  const wanted = madeSchema({
    // What was not spoken of stays, as far as its fields do.
    ...{ protected: old.protected.filter(isAmong(a.fields)) },
    ...{ views: viewsWith(old.views, isAmong(a.fields)) as unknown as Json, ...asked(a) },
    ...{ writers, owner_only, booking_domains, private: a.private ?? old.private },
  });
  const kept = (old.capture ?? []).filter((x) => x.slots.every((s) => isAmong(a.fields)(s.field)));
  const capture = [...(by.proves?.(wanted) ?? []), ...kept].slice(0, MOST_PATTERNS);
  const ends = wanted.ends ?? old.ends;
  const [isNew, isMore] = [isUndecided(t, now), addsForFew(old, wanted)];
  const schema: Schema = {
    ...wanted,
    private: wanted.private || isMore || (isNew && isForFew(now.slug, wanted, by.sentence ?? '')),
    ...(capture.length === 0 ? {} : { capture }),
    ...(ends === undefined ? {} : { ends }),
    // Other names of a column are kept, as no bot would think of naming them again.
    fields: wanted.fields.map((f) => {
      const was = old.fields.find((x) => x.name === f.name);
      return f.also === undefined && was?.also !== undefined ? { ...f, also: was.also } : f;
    }),
  };
  const text = writeSchema(schema);
  const { space } = now;
  if (text === writeSchema(old)) return { state: 'in_force' };
  if (onlyAdds(old, schema)) {
    p.files.put(t, {
      ...{ space, slug: now.slug, schema, origin: originOf(by) },
      actor: { kind: 'bot', bot: by.bot, runId: by.runId },
    });
    if (isMore && !old.private && !isNew) tellPrivate(t, p, now, by);
    return { state: 'in_force' };
  }
  const files = [{ path: pathOf(space, now.slug), text }];
  const proposal = p.proposals().queue(t, {
    ...draftOfFiles(t, { home: p.home(), roster: p.roster() }, files),
    ...{ kind: 'home_edit', origin: originOf(by), tainted: by.labels.untrusted, labels: by.labels },
    source: { bot: by.bot, threadId: by.threadId, runId: by.runId },
    oneLine: `Change what the tracker ${now.slug} holds?`,
  });
  return { state: 'pending', proposal };
}

/** Whether a field of this name is asked for. What the list holds otherwise is checked with the schema. */
const isAmong = (fields: Json): ((name: string) => boolean) => {
  const names = new Set(
    (Array.isArray(fields) ? fields : []).map((f) => (f as { name?: Json } | null)?.name),
  );
  return (name) => names.has(name);
};
/** A view without one of its columns is still that view. Without a field that chooses its rows it would show others. */
const viewsWith = (views: readonly ViewDef[], isThere: (name: string) => boolean): ViewDef[] =>
  views.flatMap((v) => {
    const columns = v.columns.filter(isThere);
    return columns.length === 0 || !v.where.every((c) => isThere(c.field))
      ? []
      : [{ ...v, columns, sort: v.sort.filter((s) => isThere(s.field)) }];
  });

function onlyAdds(old: Schema, next: Schema): boolean {
  const same = (x: unknown, y: unknown): boolean => JSON.stringify(x) === JSON.stringify(y);
  const isOld = (name: string): boolean => old.fields.some((f) => f.name === name);
  return (
    old.fields.every((f) => {
      const now = next.fields.find((x) => x.name === f.name);
      return now !== undefined && now.type === f.type && same(now.options, f.options);
    }) &&
    same(old.key, next.key) &&
    same([...old.protected].sort(), next.protected.filter(isOld).sort()) &&
    (next.private || !old.private)
  );
}
