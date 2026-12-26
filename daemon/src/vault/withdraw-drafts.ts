import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Swap, swapped } from '../redact/withheld.ts';
import type { Tx } from '../store/index.ts';
import type { Reach } from './reach.ts';
import { inThreads, isObject, isSame, parsed } from './withdraw-values.ts';

/*
 * What a draft keeps beside its card (R-545): its text and what the model wrote as files, what was asked for, for whom,
 * what the lint found, and what the owner's edits taught. The digest of the model's text joins these rows, and it could be
 * tried against guesses, so it follows the text.
 */

/** When anything of a draft was written last. All of it goes by this one time, so that no copy keeps what another lost. */
export const DRAFT_AT = `max(d.edited_at, ifnull((SELECT max(s.created_at) FROM style_events s WHERE s.draft_id = d.id), 0))`;
export const OF_DRAFT = { at: DRAFT_AT, thread: 'd.thread_id', join: 'JOIN drafts d ON d.id = x.draft_id' };

/** The files of drafts, each with the action that sends it. */
export const DRAFT_FILES = [
  ['drafts', 'text_blob', 'x.id'],
  ['style_events', 'draft_blob', 'x.draft_id'],
  ['style_events', 'final_blob', 'x.draft_id'],
] as const;

/** What people or a model wrote. The rest says how a draft hangs together, or has names of its own (`recipients`). */
const WORDS: ReadonlySet<string> = new Set([
  ...[
    'subject',
    'accountName',
    'missing',
    'wrote',
    'answersTo',
    'outside',
    'signature',
    'modelText',
    'writtenFor',
  ],
  ...['wroteBefore', 'ask'],
]);
const contextWithout = (context: JsonObject, swaps: readonly Swap[]): JsonObject =>
  Object.fromEntries(
    Object.entries(swapped(context, swaps)).map(([name, v]) => [
      name,
      WORDS.has(name) ? swapped(context[name] ?? null, swaps, { whole: 'all' }) : v,
    ]),
  );

/** A report of the lint: what it found and wanted stands in the words of the text. */
function lintWithout(lint: JsonObject, swaps: readonly Swap[], digest: string | undefined): JsonObject {
  const texts = (v: Json): Json =>
    typeof v === 'string' ? swapped(v, swaps) : Array.isArray(v) ? v.map(texts) : v;
  const inside = (v: Json | undefined): Json =>
    isObject(v)
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'rule' ? x : texts(x)]))
      : (v ?? null);
  const { failures, features, mirror } = lint;
  return {
    ...lint,
    ...(Array.isArray(failures) ? { failures: failures.map(inside) } : {}),
    ...(features === undefined ? {} : { features: inside(features) }),
    ...(mirror === undefined ? {} : { mirror: inside(mirror) }),
    ...(digest === undefined ? {} : { modelTextBlob: digest }),
  };
}

/** The rows of the drafts, after their files were written anew. */
export function rewriteDrafts(
  t: Tx,
  threads: string,
  reach: Reach,
  isWaiting: (action: string) => boolean,
): void {
  const swapsOf = (row: Record<string, unknown>): readonly Swap[] => {
    const [thread, action] = [String(row['thread_id']), row['action_id']];
    return typeof action === 'string' && isWaiting(action)
      ? reach.least(thread)
      : reach.at(thread, Number(row['at']));
  };
  for (const d of t
    .prepare(
      `SELECT d.id, d.thread_id, d.action_id, d.target, d.claims, d.lint, d.context, ${DRAFT_AT} AS at FROM drafts d
       WHERE d.thread_id ${inThreads}`,
    )
    .all([threads])) {
    const swaps = swapsOf(d);
    const old = [d['target'], d['claims'], d['lint'], d['context']].map(parsed);
    const [target = null, claims = null, lint = null, context = null] = old;
    if (!isObject(lint) || !isObject(context)) continue;
    const next = contextWithout(context, swaps);
    const [was, is] = [context['modelText'], next['modelText']];
    const isJoined = typeof was === 'string' && typeof is === 'string' && was !== is;
    const digest = isJoined && lint['modelTextBlob'] === sha256Hex(was) ? sha256Hex(is) : undefined;
    const all = [
      swapped(target, swaps, { whole: 'all' }),
      swapped(claims, swaps, { whole: 'all' }),
      lintWithout(lint, swaps, digest),
      next,
    ];
    if (!isSame(all, old))
      t.prepare('UPDATE drafts SET target = ?, claims = ?, lint = ?, context = ? WHERE id = ?').run([
        ...all.map((v) => JSON.stringify(v)),
        String(d['id']),
      ]);
  }
  for (const s of t
    .prepare(
      `SELECT x.id, x.draft_blob, x.diff, x.recipients, x.lint, d.thread_id, d.action_id, ${DRAFT_AT} AS at
       FROM style_events x JOIN drafts d ON d.id = x.draft_id WHERE d.thread_id ${inThreads}`,
    )
    .all([threads])) {
    const swaps = swapsOf(s);
    const old = [s['diff'] ?? 'null', s['recipients'], s['lint']].map(parsed);
    const [diff = null, recipients = null, lint = null] = old;
    const blob = String(s['draft_blob']);
    const all = [
      swapped(diff, swaps, { whole: 'all' }),
      swapped(recipients, swaps, { whole: 'all' }),
      isObject(lint)
        ? lintWithout(lint, swaps, 'modelTextBlob' in lint && !blob.startsWith('purged:') ? blob : undefined)
        : lint,
    ];
    if (isSame(all, old)) continue;
    const [lines = null, ...rest] = all;
    t.prepare('UPDATE style_events SET diff = ?, recipients = ?, lint = ? WHERE id = ?').run([
      lines === null ? null : JSON.stringify(lines),
      ...rest.map((v) => JSON.stringify(v)),
      String(s['id']),
    ]);
  }
}
