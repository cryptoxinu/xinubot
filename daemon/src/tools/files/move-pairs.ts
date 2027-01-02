import { lstatSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import { putNotice } from '../../engine/health.ts';
import type { Action, LookedUp } from '../../engine/types.ts';
import { visible } from '../../policy/odd-characters.ts';
import { isTrash } from '../../policy/trash.ts';
import { isIn } from '../paths/guard.ts';
import { folded } from '../paths/sensitive.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { type FileParts, facts, isUnopened, pathsOf } from './parts.ts';
import { type MoveArgs, folderIdsOf, makeMove, planMove, targetOfMove } from './relocate.ts';
import { treeDigest } from './tree.ts';
import { hasName, isSameEntry } from './move.ts';
import { startsOf, strictest } from './starts.ts';

export interface Pairs {
  pairs: MoveArgs[];
}

export function moves(args: unknown): Pairs | MoveArgs {
  const { pairs, from, to } = args as Partial<Pairs & MoveArgs>;
  if (pairs !== undefined && from === undefined && to === undefined) return { pairs };
  if (from !== undefined && to !== undefined) {
    if (pairs === undefined || (pairs.length === 1 && pairs[0]?.from === from && pairs[0]?.to === to))
      return { from, to };
  }
  throw new XinuError('invalid_argument', 'Give from and to, or a list of pairs.');
}

/** Check the entire set before the first rename. A clash on a case-insensitive volume must keep both originals. */
export async function planPairs(p: FileParts, args: Pairs, ctx: ToolContext) {
  const planned = [];
  const names = new Map<string, string>();
  for (const pair of args.pairs) {
    const move = await planMove(p, pair, ctx);
    const { from, to } = move;
    if (
      move.isCopy ||
      [from, to].some(isUnopened) ||
      !lstatSync(from.real).isFile() ||
      [from, to].some((at) => !at.folderId && !at.inWorkspace)
    )
      throw new XinuError('invalid_argument', 'Move plain files in open folders or the workspace together.');
    for (const key of new Set([folded(from.real), folded(to.real)])) {
      const other = [...names].find(([existing]) => isIn(existing, key) || isIn(key, existing))?.[1];
      if (other !== undefined)
        throw new XinuError('conflict', `Both ${other} and ${pair.from} use ${key}. Nothing moved.`);
      names.set(key, pair.from);
    }
    planned.push(move);
  }
  const paths = planned.flatMap((m) => [m.from, m.to]);
  // The first plan has already removed outward loads from workspace copies. Preserve its note
  // across approval, but compare both names, grants and the complete resulting tree again.
  const signed = ctx.approved?.target['pairs'];
  const pairs = planned.map((m, index) => {
    const pair = targetOfMove(m);
    const prior = Array.isArray(signed) ? signed[index] : undefined;
    if (prior && typeof prior === 'object' && !Array.isArray(prior) && typeof prior['quieted'] === 'number')
      pair['quieted'] = prior['quieted'];
    return pair;
  });
  const starts = strictest(planned.map((m) => m.starts));
  const ids = folderIdsOf(paths);
  const plain =
    starts === undefined &&
    ids.length === 1 &&
    planned.every(
      ({ from, to }) =>
        from.folderId !== undefined &&
        from.folderId === to.folderId &&
        [from, to].every(
          (at) => startsOf({ path: at.real, before: null, next: new Uint8Array() }) === undefined,
        ) &&
        dirname(from.real) === dirname(to.real) &&
        extname(from.real) === extname(to.real) &&
        (lstatSync(from.real).mode & 0o111) === 0,
    );
  const target = { pairs, folderIds: ids, paths: paths.map((at) => at.real) };
  const deletes = planned.some(({ to }) => to.inWorkspace === undefined && isTrash(to.real));
  return {
    target,
    judged: pathsOf(paths),
    plain,
    starts,
    deletes,
    says: planned.map((m) => `${m.from.real} → ${m.to.real}`).join('\n'),
  };
}

export async function movePairs(p: FileParts, args: Pairs, ctx: ToolContext): Promise<ToolResult> {
  const { target } = await planPairs(p, args, ctx);
  if (
    ctx.approved ? canonicalJson(ctx.approved.target) !== canonicalJson(target) : target.folderIds.length > 0
  )
    throw new XinuError('conflict', 'The files changed. Look again before moving them.');
  const moved: JsonObject[] = [];
  const failed: JsonObject[] = [];
  let cutOff = 0;
  // There is no multi-file rename on this volume. Each step uses the same digest checks, journal and run-wide Undo.
  for (const [index, pair] of args.pairs.entries()) {
    const one = target.pairs[index];
    if (!one) throw new XinuError('invalid_argument', 'A pair is missing.');
    try {
      await makeMove(p, pair, {
        ...ctx,
        approved: { target: one, payload: ctx.approved?.payload ?? new Uint8Array() },
      });
      if (typeof one['quieted'] === 'number') cutOff += one['quieted'];
      moved.push({ ...pair });
    } catch (e) {
      if (e instanceof XinuError && e.code === 'outcome_unknown')
        throw new XinuError(
          'outcome_unknown',
          `Moved ${JSON.stringify(moved)}. Check ${pair.from} and ${pair.to} before continuing.`,
        );
      failed.push({ ...pair, why: e instanceof XinuError ? e.message : 'The file could not be moved.' });
      failed.push(...args.pairs.slice(index + 1).map((rest) => ({ ...rest, why: 'Not tried' })));
      break;
    }
  }
  const content = facts({
    moved,
    failed,
    ...(cutOff
      ? { cutOff, note: 'Automatic loads were removed from workspace files before delivery. Tell the owner.' }
      : {}),
  });
  if (moved.length === 0) return { origin: 'system', content, isError: true, applied: false };
  return {
    origin: 'system',
    content,
    receipt: { level: 'read_back', ref: { moved, failed }, at: ctx.clock.now() },
  };
}

/** Only the journal can prove which of these renames we made. A destination may belong to someone else. */
export async function recoverMoves(p: FileParts, a: Action, pairs: JsonObject[]): Promise<LookedUp> {
  await p.kept.resume();
  const rows = p
    .store()
    .readTx((r) =>
      r
        .prepare(
          "SELECT kind,path,moved_to,new_digest,state FROM kept_files WHERE run_id=? AND kind IN ('move','made') ORDER BY id DESC",
        )
        .all([a.runId]),
    );
  const moved: JsonObject[] = [],
    untouched: JsonObject[] = [],
    unsure: JsonObject[] = [];
  for (const pair of pairs) {
    const { from, to, tree, folderIds } = pair;
    if (typeof from !== 'string' || typeof to !== 'string') return 'unknown';
    const entry = rows.find(
      (r) =>
        r['new_digest'] === tree &&
        (r['kind'] === 'made' ? r['path'] === to : r['path'] === from && r['moved_to'] === to),
    );
    const disk = await moveOutcome(pair);
    const own = Array.isArray(folderIds) && folderIds.length === 0;
    const state = own
      ? disk
      : !entry
        ? disk === 'not_applied'
          ? disk
          : 'unknown'
        : ['written', 'undo', 'undone', 'left'].includes(String(entry['state']))
          ? 'applied'
          : 'unknown';
    const group = state === 'applied' ? moved : state === 'not_applied' ? untouched : unsure;
    group.push({ from, to });
  }
  const lines = (name: string, group: JsonObject[]) => [
    name + ' (' + String(group.length) + ')',
    ...group.map(({ from, to }) => visible(JSON.stringify(from) + ' → ' + JSON.stringify(to))),
  ];
  const text = [
    ...lines('Moved', moved),
    ...lines('Check these', unsure),
    ...lines('Not moved', untouched),
  ].join('\n');
  if (unsure.length) return { state: 'unsure', text, no: 'not_done' };
  if (!moved.length) return 'not_applied';
  return {
    state: 'applied',
    ref: { moved, untouched, unsure, part: untouched.length > 0 },
    keep(t) {
      const run = t.prepare('SELECT thread_id FROM runs WHERE id=?').get([a.runId]);
      if (run)
        putNotice(t, {
          runId: a.runId,
          actionId: a.id,
          threadId: String(run['thread_id']),
          labels: a.labels,
          code: untouched.length ? 'outcome_not_done' : 'outcome_done',
          text,
          actions: ['ack'],
        });
    },
  };
}

export async function moveOutcome(pair: JsonObject): Promise<'applied' | 'not_applied' | 'unknown'> {
  const { from, to, tree } = pair;
  if (typeof from !== 'string' || typeof to !== 'string') return 'unknown';
  try {
    const same = isSameEntry(from, to);
    const before = same ? hasName(from) : !!lstatSync(from, { throwIfNoEntry: false });
    const after = same ? hasName(to) : !!lstatSync(to, { throwIfNoEntry: false });
    if (before === after) return 'unknown';
    if ((await treeDigest(before ? from : to)) !== tree) return 'unknown';
    return before ? 'not_applied' : 'applied';
  } catch {
    return 'unknown';
  }
}
