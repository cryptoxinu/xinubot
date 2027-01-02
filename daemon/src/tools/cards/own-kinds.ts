import { basename, extname } from 'node:path';
import type { Json, ProgressStep } from '@xinu/proto';
import { requireFirstWords } from '../../bots/designer/opening.ts';
import { XinuError } from '../../errors.ts';
import type { JSONSchema } from '../../models/types.ts';
import { placeAttachments } from '../files/attachments.ts';
import { readAt } from '../files/host-folder.ts';
import { sha256 } from '../files/hash.ts';
import { pictureType } from '../files/kinds.ts';
import { type FileParts, isFree, knownAt, readable } from '../files/parts.ts';
import { previewOf } from '../files/previews.ts';
import { textOf } from '../files/read.ts';
import { type Quieted, quieted } from '../files/quiet.ts';
import { TRIPS } from '../../trackers/domains.ts';
import { findCollection, findRow } from '../../trackers/rows.ts';
import { requireSight } from '../../trackers/store.ts';
import { putTrip, tripOf } from '../../trackers/trip-card.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { type DigestArgs, digestCard } from './digest.ts';
import { made, registerCardKind } from './kinds.ts';

const MAX_FILE_BYTES = 50 * 1024 * 1024;

const text = (maxLength: number, minLength = 1): Json => ({ type: 'string', minLength, maxLength });
const list = (items: Json, minItems: number, maxItems: number): Json => ({
  ...{ type: 'array', items, minItems, maxItems },
});
const object = (properties: Record<string, Json>, required: string[]): JSONSchema => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const time: Json = { type: 'integer', minimum: 0 };
const cardId: Json = { type: 'string', pattern: '^crd_[0-9A-Z]{26}$' };

const SCHEMAS = {
  text: object({ markdown: text(20_000) }, ['markdown']),
  file: object({ path: text(4096), name: text(200) }, ['path']),
  progress: object(
    {
      title: text(200),
      steps: list(
        object(
          {
            ...{ label: text(200), note: text(80) },
            state: { type: 'string', enum: ['todo', 'waiting', 'doing', 'done', 'failed', 'skipped'] },
            action: object(
              {
                kind: { type: 'string', enum: ['sign_in', 'open_computer', 'open_link'] },
                url: text(2000),
              },
              ['kind'],
            ),
          },
          ['label', 'state'],
        ),
        1,
        20,
      ),
      cardId,
    },
    ['title', 'steps'],
  ),
  table: object(
    {
      title: text(200),
      columns: list(text(200), 1, 12),
      rows: list(list(text(2000, 0), 1, 12), 0, 200),
      tracker: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' },
      records: list({ type: 'string', pattern: '^rec_[0-9A-Z]{26}$' }, 0, 200),
    },
    ['columns', 'rows'],
  ),
  trip: object({ trip: text(200) }, ['trip']),
  digest: object(
    {
      title: text(200),
      range: object({ from: time, to: time }, ['from', 'to']),
      leftOut: time,
      items: list(
        object(
          {
            ...{ title: text(120), summary: text(600) },
            source: object({ kind: text(40), ref: text(500) }, ['kind', 'ref']),
            asksOwner: { type: 'boolean' },
            actions: {
              ...{ type: 'array', uniqueItems: true },
              items: { type: 'string', enum: ['draft_reply', 'open', 'dismiss'] },
            },
          },
          ['title', 'summary', 'source', 'asksOwner', 'actions'],
        ),
        1,
        50,
      ),
    },
    ['title', 'range', 'leftOut', 'items'],
  ),
} satisfies Record<string, JSONSchema>;

type TableArgs = { columns: string[]; rows: string[][]; tracker?: string; records?: string[] };

const TYPES: Readonly<Record<string, string>> = {
  ...{ '.pdf': 'application/pdf', '.json': 'application/json', '.csv': 'text/csv', '.html': 'text/html' },
  ...{ '.htm': 'text/html', '.svg': 'image/svg+xml', '.md': 'text/markdown', '.txt': 'text/plain' },
};

/**
 * The button of a step opens a page of the web and nothing else: no app by its scheme, and no address that says another
 * place than the one it leads to (SEC-109).
 */
function withPlainLink(step: ProgressStep): ProgressStep {
  const { action } = step;
  if (action === undefined) return step;
  const { kind, url } = action;
  if (kind !== 'open_link') {
    if (url !== undefined) throw new XinuError('invalid_argument', `the action ${kind} takes no url`);
    return step;
  }
  const at = URL.parse(url ?? '');
  if (at === null || !/^https?:$/.test(at.protocol) || at.username !== '' || at.password !== '')
    throw new XinuError(
      'invalid_argument',
      'open_link needs a whole web address, as https://…, without a name or password in it',
    );
  return { ...step, action: { kind, url: at.href } };
}

/** The cards that a bot has from the start. In `wire`. */
export function registerOwnKinds(p: FileParts): void {
  async function file(args: { path: string; name?: string }, ctx: ToolContext): Promise<ToolResult> {
    await p.folders.refresh?.();
    await placeAttachments(p, ctx);
    const at = readable(p, args.path, ctx.runId);
    if (!isFree(at))
      throw new XinuError(
        'policy_blocked',
        `${args.path} is in no folder that the owner has opened. Take a copy into your workspace first (files_write, move), and send that`,
      );
    const { data } = await readAt(at, p.host, MAX_FILE_BYTES);
    const known = await knownAt(p, at, sha256(data), ctx.runId);
    const name = basename(args.name ?? at.real);
    // It is judged by both of its names: the one that it has, and the one that it is given on the card.
    const quiet = [at.real, name].reduce<Quieted>(
      (q, as) => {
        if (!known.labels.untrusted) return q;
        const next = quieted(as, q.data, { isOwn: known.origin === 'agent' });
        return { ...q, ...next, removed: q.removed + next.removed };
      },
      { data, removed: 0 },
    );
    const { data: shown, removed } = quiet;
    const preview = await previewOf(name)?.({ name, data: shown, threadId: ctx.threadId, space: ctx.space });
    // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
    const stream = (async function* () {
      yield shown;
    })();
    const mediaType =
      pictureType(shown) ??
      TYPES[extname(name).toLowerCase()] ??
      (textOf(shown) === null ? 'application/octet-stream' : 'text/plain');
    const { sha256: blob } = await ctx.blobs.put(stream, {
      ...{ maxBytes: MAX_FILE_BYTES, mediaType },
      ...known,
    });
    const body = { blob, name, ...(typeof preview === 'string' ? { preview } : {}) };
    // The conversation has not read it, so the card alone says what whoever reads it from there is given.
    const id = ctx.cards.create('file', body, known.labels);
    const note = `Nobody could look into ${name}, so it may load something when it is opened.`;
    return made(id, {
      ...{ blob, ...(removed === 0 ? {} : { removed }) },
      ...(quiet.isUnread === true ? { note } : {}),
    });
  }

  function progress(
    { title, steps, cardId: id }: { title: string; steps: ProgressStep[]; cardId?: string },
    ctx: ToolContext,
  ): ToolResult {
    const body = { title, steps: steps.map(withPlainLink) as unknown as Json };
    if (id === undefined) return made(ctx.cards.create('progress', body));
    ctx.cards.update(id, body);
    return made(id);
  }

  /** The rows behind a table, in its order. The owner opens what changed in one, so each must be a row of that tracker. */
  function requireRecords({ rows, tracker: slug, records }: TableArgs, ctx: ToolContext): void {
    if (records === undefined) return;
    if (slug === undefined || records.length !== rows.length)
      throw new XinuError('invalid_argument', 'records needs the tracker, and one id for each row');
    p.store().readTx((r) => {
      const c = requireSight(r, findCollection(r, ctx.space, slug), slug, ctx.bot);
      const strange = records.find((id) => {
        const row = findRow(r, id);
        return row === null || row.space !== c.space || row.collection !== c.slug;
      });
      if (strange !== undefined)
        throw new XinuError('not_found', `${strange} is no row of ${slug}`, { id: strange });
    });
  }

  function table(args: TableArgs, ctx: ToolContext): ToolResult {
    const wrong = args.rows.findIndex((r) => r.length !== args.columns.length);
    if (wrong !== -1)
      throw new XinuError(
        'invalid_argument',
        `row ${wrong + 1} has ${args.rows[wrong]?.length} cells for ${args.columns.length} columns`,
      );
    requireRecords(args, ctx);
    return made(ctx.cards.create('table', args.tracker === undefined ? args : { ...args, space: ctx.space }));
  }

  async function digest(args: DigestArgs, ctx: ToolContext): Promise<ToolResult> {
    const card = await digestCard(args, { store: p.store(), blobs: ctx.blobs, runId: ctx.runId });
    const { gaps } = card.range;
    return made(ctx.cards.create('digest', card as unknown as Json), {
      itemIds: card.items.map((i) => i.id),
      ...(gaps.length === 0
        ? {}
        : {
            gaps: gaps as unknown as Json,
            note: 'The card says that a part of this time is missing. Do not call it complete.',
          }),
    });
  }

  /** The journey as its rows say it. The bot gives no more than its name (rule 27). */
  function trip({ trip: name }: { trip: string }, ctx: ToolContext): ToolResult {
    return ctx.commit((t) => {
      const c = findCollection(t, ctx.space, TRIPS);
      if (c !== null) requireSight(t, c, TRIPS, ctx.bot);
      const found = tripOf(t, ctx.space, name);
      if (found === null)
        throw new XinuError(
          'not_found',
          'no row of the tracker trips has that trip: query it for the names',
          {
            field: 'trip',
          },
        );
      const gaps = found.card.gaps.length;
      const more =
        gaps === 0 ? {} : { gaps, note: 'The card names what does not fit. Do not call the trip complete.' };
      const parts = found.card.segments.length;
      return { ...made(putTrip(t, ctx, found), { parts, ...more }), labels: found.labels };
    });
  }

  const now =
    <A>(fn: (args: A, ctx: ToolContext) => ToolResult) =>
    (args: A, ctx: ToolContext) =>
      Promise.try(() => fn(args, ctx));

  registerCardKind<{ markdown: string }>('text', {
    schema: SCHEMAS.text,
    run: now(({ markdown }, ctx) => {
      p.store().readTx((r) => {
        requireFirstWords(r, ctx.runId);
      });
      return made(ctx.cards.create('text', { markdown }));
    }),
  });
  registerCardKind('file', { schema: SCHEMAS.file, run: file });
  registerCardKind('progress', { schema: SCHEMAS.progress, run: now(progress) });
  registerCardKind('table', { schema: SCHEMAS.table, run: now(table) });
  registerCardKind('trip', { schema: SCHEMAS.trip, run: now(trip) });
  registerCardKind('digest', { schema: SCHEMAS.digest, run: digest });
}
