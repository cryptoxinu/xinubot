import type { EventType, JsonObject, Labels, Source } from '@xinu/proto';
import type { RowsFor } from '../documents/reader.ts';
import type { Host } from '../host.ts';
import type { JSONSchema } from '../models/types.ts';
import { Registry } from '../registry.ts';
import { type As, querySchema } from './source-query.ts';

/**
 * Where rows of a view may come from (R-411, R-599). The names are those of the schema: a closed list. A query is data
 * that one schema allows, and code of ours reads it. No query holds a line of SQL, an address or code of a bot.
 */
export type SourceName = Source['name'] | StateSource;
/**
 * The three of rule 54 of L25a. `views.json` does not list them yet. Until it does, a view that names one is refused as
 * for any other unknown name, and nothing is read for it.
 */
export type StateSource = 'usage' | 'health' | 'waiting';

/** A value of a row. Null: the field is there and empty. */
export type Cell = string | number | boolean | null;
export interface Held {
  /** The same for the same row, however often it is read. */
  id: string;
  values: Record<string, Cell>;
}
export interface Read {
  rows: Held[];
  /** Every field that a row can have, in the order of the source. */
  fields: string[];
  /** More that a query can choose and sort by. They are shown only where they are named. */
  also?: string[];
  /** Which of the fields stand where in a list, unless the query says so. */
  as?: As;
  labels: Labels;
}
/** Words for the bot, and what they give away of what was read. */
export interface Refused {
  refused: string;
  labels: Labels;
}

/** For whom a source is read: the bot of the view in the space of its conversation, and nobody else. */
export interface SourceContext {
  host: Host;
  bot: string;
  space: string;
  now: number;
  /** The day it is where the owner is, and the time zone there. */
  today: string;
  zone: string;
  /** The call in which the view is made, or for a view that is drawn anew the run that made it. */
  call: RowsFor;
}

export interface ViewSource {
  schema: JSONSchema;
  /** The tool that reads the same rows. A run that may not use it cannot read them through a view either. */
  right: { tool: string; operation: string };
  /** Null while the part that holds the rows is not in this daemon. */
  read(query: JsonObject, c: SourceContext): Promise<Read | Refused | null>;
  /** The events after which a view of these rows is drawn anew. */
  changedOn: readonly EventType[];
  /** Whether such an event is about the rows of this query. Without it each of them is. */
  touches?(query: JsonObject, event: JsonObject, view: { bot: string; space: string }): boolean;
}

export const viewSources = new Registry<SourceName, ViewSource>('view source');

/** In `wire`. `fields` are those of its own query; what every query can say stands beside them. */
export function registerViewSource(
  name: SourceName,
  s: Omit<ViewSource, 'schema'> & { fields: JsonObject; required?: string[] },
): void {
  const { fields, required, ...rest } = s;
  viewSources.add(name, { ...rest, schema: querySchema(fields, required) });
}
