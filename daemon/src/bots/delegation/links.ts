import type { Labels, MessageBlock, Origin } from '@xinu/proto';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { threadRecord } from '../../gateway/records.ts';
import type { ContextPolicy, ModelRef } from '../../models/types.ts';
import { checked, contextPolicy } from '../../runtime/provider-check.ts';
import type { ModelRole } from '../../runtime/resolve-models.ts';
import { labelsAbove } from '../../runtime/input.ts';
import type { Tx } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import type { ToolContext } from '../../tools/types.ts';
import { goesOnThere } from '../../voices/reply-to.ts';
import type { DelegationParts } from './parts.ts';

// The one helper that hangs a run on another one. Bot, space, parent, labels and mode are written here and no argument of
// a tool can name any of them (rule 4).

/** What a run has read up to now, also before a reset of its session, with the space that it works in. */
export const labelsOfCaller = (r: Reader, run: Pick<Run, 'id' | 'space'>): Labels =>
  unionLabels(labelsAbove(r, { parentId: run.id }), {
    ...{ spaces: [run.space], private: false, untrusted: false, privateSources: [] },
  });

/**
 * Refuses what no model of that bot may read, before anything is begun (rule 40), and what only a plan could answer that
 * nothing signed lets such work use (R-637). `from`: the run that would begin it.
 */
export async function requireModel(
  p: DelegationParts,
  o: { role: ModelRole; bot: string; space: string; labels: Labels; from: { runId: string } },
): Promise<void> {
  const { role, bot, space, labels, from } = o;
  // A thread that is still to come has made no choice of its own, and that of the caller's does not pass on.
  const { chain, why } = await p.pickModels()(role, { bot, space, threadId: '', below: from.runId });
  const policy: ContextPolicy = contextPolicy(labels, space);
  const { chain: left, refusal } = checked(p.allowed(), chain satisfies ModelRef[], policy);
  if (left.length === 0)
    throw new XinuError('provider_not_allowed', why ?? refusal ?? `${bot} has no model for this`, { bot });
}

/** `labels`: `caller` for work that was written in the context of the one that gives it, or what alone marks it. */
export function openThread(
  p: DelegationParts,
  t: Tx,
  o: { bot: string; space: string; title: string; caller: Run; labels: 'caller' | Labels },
): string {
  const id = p.newId('thr');
  const above = t.prepare('SELECT private_to FROM threads WHERE id = ?').get([o.caller.threadId]);
  t.prepare(
    `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
     VALUES (?, ?, ?, ?, 1, ?, '[]', ?, ?)`,
  ).run([
    ...[id, o.bot, o.space, t.clean(o.title, o.caller.threadId).slice(0, 120)],
    ...[JSON.stringify({ spaces: [], private: false, untrusted: false, privateSources: [] })],
    // What only one device may see stays with it, whoever goes on with it.
    ...[above?.['private_to'] ?? null, p.clock.now()],
  ]);
  goesOnThere(t, id, o.caller.threadId, p.clock.now());
  if (o.labels === 'caller') {
    p.labels().inherit(t, id, o.caller.threadId);
    p.labels().add(t, id, labelsOfCaller(t, o.caller), '');
  } else p.labels().add(t, id, o.labels, '');
  const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([id]) ?? {});
  t.append({ type: 'thread.created', threadId: id, payload: { thread } });
  return id;
}

/** Words between bots, in the thread where one of them reads them. The run is the one that they are about (rule 21). */
export function say(
  p: DelegationParts,
  t: Tx,
  o: { threadId: string; runId: string; text: string; origin: Extract<Origin, 'agent' | 'untrusted'> },
): string {
  const id = p.newId('msg');
  const blocks: MessageBlock[] = [{ type: 'text', text: o.text }];
  const { threadId, runId, origin } = o;
  t.putMessage({ ...{ id, threadId, runId, origin, blocks }, role: 'peer', source: 'bot' });
  return id;
}
export const originOf = (l: Pick<Labels, 'untrusted'>): 'agent' | 'untrusted' =>
  l.untrusted ? 'untrusted' : 'agent';

export const nameOfBot = (p: DelegationParts, r: Reader, slug: string): string =>
  p.roster().find(r, slug)?.file?.name ?? slug;

export const callerOf = (r: Reader, ctx: Pick<ToolContext, 'runId'>): Run => readRun(r, ctx.runId);

/** The earlier of the two: a part never gets more time than the whole has. */
export const deadlineFor = (now: number, seconds: number, above: Pick<Run, 'deadlineAt'>): number =>
  Math.min(now + seconds * 1000, above.deadlineAt ?? Infinity);
