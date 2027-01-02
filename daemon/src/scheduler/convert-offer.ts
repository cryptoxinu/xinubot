import { accessCovers } from '../policy/access.ts';
import { setMeta } from '../bots/home-log.ts';
import { writeOrigin } from '../engine/origin.ts';
import type { Json, Labels } from '@xinu/proto';
import type { Proposal, Proposals, Taken } from '../bots/proposals.ts';
import { waitsFor } from '../engine/budget.ts';
import { cancelledBy } from '../engine/fence.ts';
import { type Reader, meta, runsWhere } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { ofAutomation, settled } from '../engine/usage.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { ToolRegistry } from '../tools/types.ts';
import { type Automation, type AutomationId, fileOf, nameOf } from './automation.ts';
import { dollars } from './cost-line.ts';
import { hadItsDay } from './daily-cap.ts';
import { threadFor } from './delivery.ts';
import { formOf, isOfTask } from './forms.ts';
import { inForce } from './holds.ts';
import type { Parts } from './parts.ts';
import { judge } from './right.ts';
import { type Stored, automationsWhere, findAutomation, patchStored, talkOf } from './rows.ts';
import { MESSAGE, isRead } from './runs.ts';
import { tappedOf } from './tag.ts';

const DAY = 24 * 60 * 60_000;
const LOOKED_AT = 10;
const NOTHING_IN = 8;
const OVER_MS = 7 * DAY;
const COST_MS = 30 * DAY;
/** An offer that has its answer is not made again before this. */
const AWAY_MS = 30 * DAY;

type Better = 'check' | 'code' | 'system';
interface Offer {
  convert: { bot: string; slug: string; to: Better };
}
export interface OfferParts extends Parts {
  notify: (threadId: string) => void;
  proposals: () => Proposals;
  tools: () => Pick<ToolRegistry, 'all'>;
}

/** Rule 56: work of a model that a check or code could do is offered as that, from what is stored alone. */
export function offerCode(p: OfferParts, t: Tx): void {
  const now = p.clock.now();
  for (const s of automationsWhere(t, 'enabled = 1 AND approved_version IS NOT NULL')) {
    const a = inForce(p, t, s);
    if (a === null || a.brief === true || isAway(t, s, now)) continue;
    const to = betterForm(p, t, s, a);
    if (to === 'system' && a.task !== undefined && accessCovers(t, s.bot, 'system', 'try')) {
      if ((s.offerAfter === null || now >= s.offerAfter) && mayTry(p, t, s, now))
        trySystem(p, t, s, a, a.task.name);
    } else if (to !== null) offer(p, t, s, a, to);
  }
}

/** One that waits, or had its answer in the last 30 days. The time of the answer is kept by the day. */
function isAway(t: Tx, s: Stored, now: number): boolean {
  const last = t
    .prepare(
      `SELECT state, created_at FROM proposals WHERE kind = 'automation' AND target = ?
         AND json_type(change, '$.convert') = 'object' ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get([fileOf(s)]);
  if (last === undefined) return false;
  if (last['state'] === 'open') return true;
  if (s.offerAfter === null || s.offerAfter <= Number(last['created_at'])) {
    patchStored(t, s, { offerAfter: now + AWAY_MS });
    return true;
  }
  return now < s.offerAfter;
}

function betterForm(p: OfferParts, r: Reader, s: Stored, a: Automation): Better | null {
  if (s.holds.length > 0 || (a.prompt === undefined && !isOfTask(a))) return null;
  try {
    if (formOf(a, s.bot, p.taskForm()) === 'code') return null;
  } catch (e) {
    // One missing, expired or disabled task must not prevent offers for the others.
    if (e instanceof XinuError) return null;
    throw e;
  }
  const runs = r
    .prepare(
      `SELECT run_id, state, ended_at FROM occurrences WHERE bot = ? AND automation = ? AND run_id IS NOT NULL
         AND state IN ('done', 'nothing_to_do', 'failed') ORDER BY ended_at DESC, id DESC`,
    )
    .all([s.bot, s.slug]);
  const last = runs.slice(0, LOOKED_AT);
  const span = Number(runs[0]?.['ended_at']) - Number(runs.at(-1)?.['ended_at']);
  if (last.length < LOOKED_AT || span < OVER_MS) return null;
  const calls = last.map((x) => callsOf(p, r, String(x['run_id'])));
  const [first] = calls;
  if (first != null && calls.every((c) => c === first)) return isOfTask(a) ? 'system' : 'code';
  if (isOfTask(a)) return null;
  // A check stands before it already, and lets through what a model then finds nothing in.
  return last.filter((x) => x['state'] === 'nothing_to_do').length >= NOTHING_IN ? 'check' : null;
}

/** The calls of a run in their order, or null when code could not make them: it did more than read and tell. */
function callsOf(p: OfferParts, r: Reader, runId: string): string | null {
  const steps = r
    .prepare(
      `SELECT s.tool, s.operation, s.status FROM steps s JOIN runs r ON r.id = s.run_id
       WHERE r.root_id = ? AND s.kind = 'tool' ORDER BY s.started_at, s.n, s.id`,
    )
    .all([runId]);
  const names = steps.map((x) => ({ tool: String(x['tool']), operation: String(x['operation']) }));
  const reads = names.filter((n) => n.tool !== MESSAGE);
  // One that only writes has no work that code could take.
  if (reads.length === 0 || !reads.every((n) => isRead(p.tools().all(), n.tool, n.operation))) return null;
  return steps.every((x) => x['status'] === 'done') ? JSON.stringify(names) : null;
}

const WHAT: Readonly<Record<Better, string>> = {
  system:
    'Its last ten runs made the same reads in order. I can build a system to do these checks without a model. Convert will test it and put it to work if the checks pass.',
  check:
    'Of its last ten runs, at least eight found nothing to do. A check in code can look first, so that a model runs only when there is something.',
  code: 'Its last ten runs made the same calls in the same order. This can run as code, without a model.',
};
function offer(p: OfferParts, t: Tx, s: Stored, a: Automation, to: Better): void {
  const now = p.clock.now();
  const cost = settled(t, {
    ...ofAutomation(s.bot, s.slug),
    period: { name: '', from: now - COST_MS, to: now },
  });
  const spent = `It cost ${dollars(cost)} in the last 30 days.`;
  const change: Offer = { convert: { bot: s.bot, slug: s.slug, to } };
  p.proposals().queue(t, {
    ...{ kind: 'automation', target: fileOf(s), spaces: [s.space], origin: 'system' },
    diff: `“${a.name}”\n${WHAT[to]}\n${spent}\n`,
    source: { bot: s.bot, threadId: threadFor(p, t, s, a) },
    change: change as unknown as Json,
    // "Not now" is about this month, and not for ever.
    same: { ...change.convert, at: now },
    ...{ tainted: false, labels: s.labels satisfies Labels, oneLine: `${WHAT[to]} ${spent}` },
  });
}

/** Nobody wants what was offered any more: it is another version, or gone. */
export function lapseOffers(t: Tx, id: AutomationId, proposals: Proposals): void {
  const open = t
    .prepare(
      `SELECT id FROM proposals WHERE kind = 'automation' AND state = 'open' AND target = ?
         AND json_type(change, '$.convert') = 'object'`,
    )
    .all([fileOf(id)]);
  for (const x of open) proposals.lapse(t, String(x['id']));
}

const ASKS: Readonly<Record<Better, string>> = {
  system:
    'Build a system for the reads of this taught task. Test it with system.try. If it works, turn it on with system.propose.',
  check:
    'Put a check in code before its prompt, so that a model runs only when there is something to do. Try the check first.',
  code: 'Write its work as a script, with no model. Try the script first.',
};
/**
 * "Convert" begins a turn of the owner with that bot. The words are ours, and name it by its slug: what a bot has called
 * it is not what the owner said.
 */
export function convert(t: Tx, p: Proposal, deviceId: string): { taken: Taken; threadId: string } | null {
  const wanted = (p.change as { convert?: Offer['convert'] } | null)?.convert;
  if (wanted === undefined) return null;
  const s = findAutomation(t, wanted);
  if (s === null) throw new XinuError('not_found', 'there is no such automation any more');
  const threadId = talkOf(t, s);
  if (threadId === null) throw new XinuError('not_found', `${nameOf(s)} has no chat`);
  t.acceptOwnerMessage({
    ...{ deviceId, clientOpId: `convert-${p.id}`, threadId },
    blocks: [
      {
        ...{ type: 'text', inputKind: 'typed' },
        text: `Change your automation \`${s.slug}\`. ${ASKS[wanted.to]}`,
      },
    ],
  });
  return { taken: {}, threadId };
}

/**
 * A trial is work of the routine that nobody asked for. So it has the right to run that a firing of it has, and it begins
 * only where a firing could: with money left for the day. One that may not begin now is looked at again the next time.
 */
function mayTry(p: OfferParts, t: Tx, s: Stored, now: number): boolean {
  const j = judge(p, t, s);
  if (!j.ok || hadItsDay(t, s, j.a, now)) return false;
  return (
    waitsFor(t, { bot: s.bot, slug: s.slug, mandateId: s.mandateId, priority: j.a.priority }, now) === null
  );
}
/**
 * Whether this run is a trial for a routine. It carries the name of the routine, for its money and for whatever stops the
 * routine, and it is no firing: it has only the tools that it was given.
 */
export const isTrial = (run: Pick<Run, 'automation' | 'occurrenceId' | 'linkTools'>): boolean =>
  run.automation !== undefined && run.occurrenceId === undefined && run.linkTools !== undefined;
const trialKey = (runId: string): string => `trial_of:${runId}`;
/**
 * Whether a trial was begun for another version than the one in force, or for another routine of that name. Its tools are
 * those of that version, and the owner may have taken one away since. One of which nobody noted the version is stale too.
 */
export const isStaleTrial = (r: Reader, run: Pick<Run, 'id'>, s: Stored): boolean =>
  meta(r, trialKey(run.id)) !== tappedOf(s);
/** Whether a trial may do nothing more: it is of another version, or the routine itself may not run now (rule 4). */
export const isTrialOver = (p: Parts, r: Reader, run: Pick<Run, 'id'>, s: Stored | null): boolean =>
  s === null || isStaleTrial(r, run, s) || !judge(p, r, s).ok;
/** The trials at work or waiting that may do nothing more. One in the queue is asked for when its turn comes. */
export const trialsOver = (p: Parts, r: Reader): string[] =>
  runsWhere(
    r,
    `source = 'bot' AND state IN ('running', 'needs_owner') AND automation IS NOT NULL
       AND occurrence_id IS NULL AND link_tools IS NOT NULL`,
  ).flatMap((run) => {
    if (!isTrial(run) || run.automation === undefined || cancelledBy(run) !== null) return [];
    const s = findAutomation(r, { bot: run.bot, slug: run.automation });
    return isTrialOver(p, r, run, s) ? [run.id] : [];
  });

/** Full access covers a trial. An unattended suggestion is no order to put it to work. */
function trySystem(p: OfferParts, t: Tx, s: Stored, a: Automation, task: string): void {
  const threadId = threadFor(p, t, s, a);
  const runId = p.newId('run');
  const now = p.clock.now();
  const tools = [
    'skill.load',
    'system.try',
    'send_card.text',
    ...a.tools.flatMap((name) => {
      const [tool = '', op] = name.split('.');
      const operations =
        p
          .tools()
          .all()
          .find((x) => x.name === tool)?.operations ?? {};
      return Object.keys(operations)
        .filter((x) => (op === undefined || x === op) && operations[x]?.effect === 'read')
        .map((x) => tool + '.' + x);
    }),
  ];
  t.prepare(
    `INSERT INTO runs (id,root_id,thread_id,bot,space,source,mode,attended,state,model,lane,budget_micro,
       spent_micro,generation,automation,link_tools,created_at)
     VALUES (:id,:id,:thread,:bot,:space,'bot','ask',0,'queued','','native',:budget,0,0,:slug,:tools,:at)`,
  ).run({
    id: runId,
    thread: threadId,
    bot: s.bot,
    space: s.space,
    budget: a.budget.perRunMicro,
    slug: s.slug,
    tools: JSON.stringify([...new Set(tools)]),
    at: now,
  });
  writeOrigin(t, runId, 'proactive');
  setMeta(t, trialKey(runId), tappedOf(s), now);
  if (s.mandateId !== null) p.mandates().bind(t, { runId }, s.mandateId);
  t.append({ type: 'run.state', threadId, payload: { runId, state: 'queued' } });
  const text = `Load the taught task \`${task}\`. Build a system for its repeated reads and test it with system.try. Do not turn it on. Tell the owner in one line with send_card.text what worked or what stopped you.`;
  t.putMessage({
    threadId,
    runId,
    role: 'system',
    source: 'bot',
    origin: 'system',
    blocks: [{ type: 'text', text }],
  });
  patchStored(t, s, { offerAfter: now + AWAY_MS });
  queueMicrotask(() => p.notify(threadId));
}
