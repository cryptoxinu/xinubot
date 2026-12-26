import type { Json, JsonObject, Labels } from '@xinu/proto';
import { readingFor } from '../../capture/entry.ts';
import { MARK } from '../../capture/mark.ts';
import { readBy } from '../../capture/patterns.ts';
import { isPrivate } from '../../capture/private.ts';
import { isSameEntry, proved } from '../../capture/prove.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { patternOf } from '../../trackers/capture-form.ts';
import type { Wanted } from '../../trackers/define.ts';
import { askedBy, saidOn } from '../../trackers/said.ts';
import {
  type Collection,
  type FieldDef,
  type Pattern,
  type Schema,
  type Values,
  textOf,
} from '../../trackers/types.ts';

/** The one message of the owner that a run answers, with nothing of another hand in it. */
export interface Told {
  id: string;
  words: string;
}
/** Null in a talk that has read something from outside: nobody can tell whose names and patterns a bot gives there. */
export function toldIn(r: Reader, w: { runId: string; space: string; labels: Labels }): Told | null {
  const [one, ...more] = askedBy(r, w.runId);
  if (w.labels.untrusted || one === undefined || more.length > 0 || !one.isTheirs) return null;
  return saidOn(r, one.id, w.space) === null ? null : { id: one.id, words: one.words };
}

const list = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : []);
const nameIn = (f: Json): Json | undefined => (f as JsonObject | null)?.['name'];
const typeIn = (f: Json): Json | undefined => (f as JsonObject | null)?.['type'];
/** A key of one of these names a thing, and every other one a time or a size, of which two can be alike. */
const NAMES: ReadonlySet<unknown> = new Set(['text', 'select', 'person', 'url']);

/**
 * A tracker that is asked for with its first row. When its key names no thing, it is a log: each entry is a row of its own,
 * by a mark that code gives it, on a day. `now`: the tracker that is there already.
 */
export function withRow(a: Wanted, now: Schema | null, words: string): Wanted {
  const fields = list(a.fields);
  if (now !== null) {
    const missing = now.key.filter((k) => !fields.some((f) => nameIn(f) === k));
    const back = now.fields.filter((f) => missing.includes(f.name));
    return { ...a, fields: [...fields, ...(back as unknown as Json[])], key: a.key ?? now.key };
  }
  const secret = isPrivate(
    [words, a.collection, ...fields.map((f) => textOf(nameIn(f)))].join(' '),
    fields.map((f) => ({ type: typeIn(f) as FieldDef['type'] })),
  );
  const more = secret ? { private: true } : {};
  const key = list(a.key);
  if (key.some((k) => NAMES.has(typeIn(fields.find((f) => nameIn(f) === k) ?? null))))
    return { ...a, ...more };
  const own = fields.filter((f) => nameIn(f) !== MARK);
  const isDated = own.some((f) => ['date', 'datetime'].includes(textOf(typeIn(f))));
  const day = isDated || own.some((f) => nameIn(f) === 'date') ? [] : [{ name: 'date', type: 'date' }];
  const all = [...day, ...own];
  const by = all.find((f) => ['date', 'datetime'].includes(textOf(typeIn(f))));
  const newest = {
    ...{ name: 'newest', columns: all.map((f) => nameIn(f) ?? null) },
    ...(by === undefined ? {} : { sort: [{ field: nameIn(by) ?? null, dir: 'desc' }] }),
  };
  return {
    ...{ ...a, ...more, fields: [...all, { name: MARK, type: 'text' }], key: [MARK] },
    ...(a.views === undefined ? { views: [newest] } : {}),
  };
}

/**
 * The patterns of a bot that hold for what the owner has just said (rule 54). One that has no right form is left out as well:
 * what the owner told is written down whether or not the next one can be read without a model.
 */
export function provenBy(
  r: Reader,
  c: Collection,
  w: { given: Json | undefined; told: Told | null; row: Values; at: number },
): Pattern[] {
  const { told } = w;
  if (told === null) return [];
  const all = list(w.given)
    .slice(0, 10)
    .flatMap((x): Pattern[] => {
      try {
        return [patternOf(x, c.schema.fields)];
      } catch (e) {
        if (e instanceof XinuError) return [];
        throw e;
      }
    });
  const how = readingFor(r, c, w.at);
  return proved(all, { sentence: told.words, row: w.row, how });
}

/** Whether the row is all that the owner has said, by a pattern of the tracker. */
export function isWhole(
  r: Reader,
  c: Collection,
  w: { told: Told | null; row: Values; at: number },
): boolean {
  const { told } = w;
  if (told === null) return false;
  const how = readingFor(r, c, w.at);
  return (c.schema.capture ?? []).some((p) => {
    const read = readBy(p, told.words, how);
    return read !== null && isSameEntry(read, w.row, how);
  });
}
