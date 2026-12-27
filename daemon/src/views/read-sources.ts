import type { ErrorCode, Json, JsonObject, Labels, View } from '@xinu/proto';
import { refusedTo } from '../bots/delegation/rights.ts';
import type { RowsFor } from '../documents/reader.ts';
import { readRun } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { argsFault } from '../tools/schema.ts';
import type { ToolContext } from '../tools/types.ts';
import { plainName } from './aliases.ts';
import { isObject, nodeOf } from './form.ts';
import { type SourceRows, answered } from './source-query.ts';
import { type SourceContext, type SourceName, type ViewSource, viewSources } from './source-registry.ts';

/**
 * What one source answers a view: its rows, why the bot does not get them, or null where nobody has built it yet.
 * `forNow`: the rows could not be had at this moment. Without it they are not for this bot, or are not there any more.
 */
export type SourceAnswer = SourceRows | { refused: string; forNow?: true } | null;
export interface Sources {
  /** By the id that the view gives to the source. */
  answers: ReadonlyMap<string, SourceAnswer>;
  /** Of everything that was read for them. */
  labels: Labels;
}

const NAMES = nodeOf('Source').properties?.['name']?.enum ?? [];
const MOST_SOURCES = nodeOf('View').properties?.['sources']?.maxItems ?? 0;
/** What says nothing about whether the bot may read the rows. */
const FOR_NOW: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  ...(['timeout', 'tool_failed', 'provider_error', 'unreachable'] as const),
  ...(['host_busy', 'sandbox_unavailable', 'disk_low'] as const),
]);

export type Reading = RowsFor & Pick<ToolContext, 'bot' | 'clock'>;

/**
 * Reads the sources that a view names, for the bot whose call this is and in the space of its conversation. `again`: for
 * a view that stands, which is read for its bot. What the run that looks at it may see of that is `beyondRun` (R-620).
 */
export async function readSources(
  host: Host,
  view: Json,
  call: Reading,
  { again = false }: { again?: boolean } = {},
): Promise<Sources> {
  const answers = new Map<string, SourceAnswer>();
  let labels = NONE;
  const now = call.clock.now();
  const zone = host.store.readTx(ownerZone);
  const { bot, space } = call;
  const c: SourceContext = { host, bot, space, now, zone, today: dayOf(now, zone).name, call };
  for (const { id, name, query } of named(view)) {
    if (answers.has(id)) continue;
    const got = await readOne(name, query, c, again);
    answers.set(id, got.answer);
    labels = unionLabels(labels, got.labels);
  }
  return { answers, labels };
}

/** The sources that the bot may read no more, or that are not there any more. */
export const closedIn = (answers: Sources['answers']): string[] =>
  [...answers].flatMap(([id, a]) => (a !== null && 'refused' in a && a.forNow !== true ? [id] : []));

/** The sources of a view whose rows this run may not read, by their ids in it. It is asked at each look (R-620). */
export function beyondRun(host: Host, view: View, runId: string): string[] {
  const all = named(view as unknown as Json);
  if (all.length === 0) return [];
  const run = host.store.readTx((r) => readRun(r, runId));
  return all.flatMap(({ id, name }) => {
    const source = viewSources.get(name as SourceName);
    // Where nobody says which right it takes, a run that was given a list of tools has none.
    const isBeyond = source === undefined ? run.link !== undefined : refusedTo(run, rightOf(source)) !== null;
    return isBeyond ? [id] : [];
  });
}
const rightOf = ({ right }: ViewSource): ViewSource['right'] & { effect: 'read' } => ({
  ...{ ...right, effect: 'read' as const },
});

function named(view: Json): { id: string; name: string; query: JsonObject }[] {
  const sources = isObject(view) ? view['sources'] : undefined;
  if (!Array.isArray(sources)) return [];
  return sources.slice(0, MOST_SOURCES).flatMap((s) => {
    if (!isObject(s)) return [];
    const { id, name, query } = s;
    const own = NAMES.find((n) => typeof name === 'string' && plainName(n) === plainName(name));
    return own === undefined || (typeof id !== 'string' && typeof id !== 'number')
      ? []
      : [{ id: String(id), name: own, query: isObject(query) ? query : {} }];
  });
}

async function readOne(
  name: string,
  query: JsonObject,
  c: SourceContext,
  again: boolean,
): Promise<{ answer: SourceAnswer; labels: Labels }> {
  const { host, call } = c;
  const source = viewSources.get(name as SourceName);
  if (source === undefined) return { answer: null, labels: NONE };
  const refused = (
    says: string,
    labels = NONE,
    forNow = false,
  ): { answer: SourceAnswer; labels: Labels } => ({
    answer: {
      refused: `the source ${JSON.stringify(name)}: ${says}`,
      ...(forNow ? { forNow: true as const } : {}),
    },
    labels,
  });
  const fault = argsFault(source.schema, query);
  if (fault !== null) return refused(`${fault}. Its fields and an example: help with "sources"`);
  const beyond = again
    ? null
    : refusedTo(
        host.store.readTx((r) => readRun(r, call.runId)),
        rightOf(source),
      );
  if (beyond !== null) return refused(beyond.text);
  let labels = NONE;
  try {
    const read = await source.read(query, c);
    if (read === null) return { answer: null, labels };
    ({ labels } = read);
    if ('refused' in read) return refused(read.refused, labels);
    const rows = answered(read, query, c.today);
    const { value } = host.port('redactor').redactJson(rows.rows as unknown as Json, 'store', {
      thread: call.threadId,
    });
    return { answer: { ...rows, rows: value as unknown as SourceRows['rows'] }, labels };
  } catch (e) {
    if (e instanceof XinuError) return refused(e.message, labels, FOR_NOW.has(e.code));
    throw e;
  }
}
