import { sha256Hex, canonicalJson } from '@xinu/proto/signing';
import type { JsonObject } from '@xinu/proto';
import { inQuestion } from '../engine/in-question.ts';
import { type Reader, findRun, readRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Case } from './case.ts';
import { sinkOf } from './disclosure.ts';
import { isHeldToAsk } from './access.ts';
import { freeRule, sharedRule } from './free-list.ts';
import { type AccessAnswer, isNewSinceSigned, startsByItself } from './kinds.ts';
import { hardBlock } from './hard-blocks.ts';
import { neededFacts, unattendedGate } from './registries.ts';
import { isLocalOnly, mcpServer, names, settingOf, toolsOf } from './settings.ts';
import type { Decision } from './types.ts';
import { refusalFor } from './untold.ts';

export type Fired = Decision['rules'][number];
const fired = (step: Fired['step'], ruleId: string): Fired => ({ step, ruleId });

/** Writes that only speak to the owner, and so go on in `read_only`. */
const TO_OWNER = new Set(['ask_owner', 'send_card']);

/** A refusal of an action that has no subject names its exact target. */
export const exactTarget = (target: JsonObject): JsonObject => ({
  kind: 'exact',
  targetSha256: sha256Hex(canonicalJson(target)),
});

/**
 * Steps 1 to 3: the rule that blocks this action, or null. `signed`: the owner approved this exact action, so the
 * silence limit does not speak of it (rule 27).
 */
export function blockOf(c: Case, o: { dataRoot: string; signed: boolean }): Fired | null {
  const hard = hardBlock(c, o.dataRoot);
  if (hard !== null) return fired(1, `hard.${hard}`);
  // A tool that nobody described could forget the very fact that would stop it.
  if (neededFacts(c.where) === undefined) return fired(1, 'hard.facts');
  return refusalOf(c) ?? settingBlock(c) ?? (o.signed ? null : silence(c));
}

/** Step 2: an action that the owner refused for good. */
function refusalOf(c: Case): Fired | null {
  const { a, t } = c;
  const mine = new Set([...c.subjects, exactTarget(a.target)].map((s) => canonicalJson(s as JsonObject)));
  const id = refusalFor(t, { tool: a.tool, operation: a.operation, bot: a.run.bot }, mine);
  return id === null ? null : fired(2, `denial.${id}`);
}

/** Step 3. */
function settingBlock(c: Case): Fired | null {
  const { a, t, run, external } = c;
  const { tool, operation } = a;
  const sink = sinkOf(c)?.kind;
  if ((sink === 'listed_search' || sink === 'listed_reader') && staysHere(c))
    return fired(3, 'setting.local_only');
  if (settingOf(t, { bot: run.bot, space: run.space, tool, operation }) === 'block')
    return fired(3, 'setting.block');
  if (run.mode === 'read_only' && a.effect !== 'read' && !(TO_OWNER.has(tool) && !external))
    return fired(3, 'mode.read_only');
  if (c.account !== null && (c.account.paused || c.account.removing)) return fired(3, 'account.paused');
  if (!mayUse(c, run.bot)) return fired(3, 'bot_permission');
  // A child has no more than each of those that asked for it.
  for (let up = run.parentId; up !== undefined;) {
    const parent = findRun(t, up);
    if (parent === null) return fired(3, 'parent_tools');
    const its = { bot: parent.bot, space: parent.space, tool, operation };
    if (settingOf(t, its) === 'block' || !mayUse(c, parent.bot)) return fired(3, 'parent_tools');
    up = parent.parentId;
  }
  return null;
}

/** Whether anything in this context belongs to a space whose text goes to no search and no page reader (R-266). */
const staysHere = (c: Case): boolean =>
  [c.run.space, ...c.a.labels.spaces].some((space) => isLocalOnly(c.t, space));

/** A server's tools are the bot's only when it may use the server, reads included (L28a). */
function mayUse(c: Case, bot: string): boolean {
  if (!c.external && mcpServer(c.a.tool) === null) return true;
  const tools = toolsOf(c.t, bot);
  return tools === null || names(tools, c.a.tool, c.a.operation);
}

/** Rule 27: nobody is there, and the owner has been silent for too long. */
function silence(c: Case): Fired | null {
  if (!c.external || c.run.attended) return null;
  return unattendedGate()(c.run) ? null : fired(3, 'silence_limit');
}

/** What a run has heard that could have come from somebody else, by the rule that then asks. */
export type Doubt = 'cli_cap' | 'device_cap';

/**
 * Whether somebody who may not be the owner had a word in this run, in one above it, or in what their threads still hold.
 * `cli_cap`: a command line, where any program of that account could have written it, so such a run is never trusted like
 * one from a device with a screen (R-264). A device that nobody knows counts as one. `device_cap`: a device that the
 * owner has not called theirs, or has said is not (R-541).
 */
export function doubtOf(r: Reader, run: Run): Doubt | null {
  for (
    let at: Run | null = run;
    at !== null;
    at = at.parentId === undefined ? null : findRun(r, at.parentId)
  ) {
    // Only a reset starts empty: the other sessions open with what the one before them left. The first one of a chat
    // begins after the words that began the chat, so its time says nothing.
    const row = r
      .prepare(
        `SELECT 1 AS n FROM messages m LEFT JOIN devices d ON d.id = m.device_id
         WHERE m.role = 'owner' AND ifnull(d.kind, 'cli') = 'cli' AND (m.run_id = ?1 OR (m.thread_id = ?2
           AND m.created_at >= ifnull((SELECT max(started_at) FROM sessions WHERE thread_id = ?2
             AND reason = 'reset'), 0)))
           -- What a device wrote that was never the owner's is in no run that begins after they have said so.
           AND ifnull(d.disowned_at >= ?3, 1) LIMIT 1`,
      )
      .get([at.id, at.threadId, at.createdAt]);
    if (row !== undefined) return 'cli_cap';
  }
  return inQuestion(r, run.id) ? 'device_cap' : null;
}

/**
 * Whether the owner's own words began it, and not a time, a mail, the program or a tap on a view, whose words are those
 * of a program (R-414). Every run that a device asks for has the owner as its source, so the message itself is looked at.
 */
export function isBegunByOwner(r: Reader, root: Run): boolean {
  if (root.source !== 'owner' || root.automation !== undefined) return false;
  const first = r
    .prepare("SELECT source FROM messages WHERE run_id = ? AND role = 'owner' ORDER BY id LIMIT 1")
    .get([root.id]);
  return first?.['source'] === 'owner';
}
/** The same, and nobody else had a word in it: no command line, and no device that is not theirs (R-264, R-541). */
export const isFromOwner = (r: Reader, run: Run): boolean =>
  isBegunByOwner(r, readRun(r, run.rootId)) && doubtOf(r, run) === null;

/**
 * Writes of a run that stay in its own talk or workspace, and those that only bring the owner something to decide. By the
 * tool, or by the tool and its operation. Any other is read in other talks later.
 */
const STAYS = new Set([
  ...['ask_owner', 'send_card', 'files_write', 'shell', 'house.act'],
  ...['memory.forget_request', 'bot_admin.propose_edit', 'bot_admin.export', 'skill_admin.propose'],
]);

/**
 * Whether what this action leaves behind would carry the words of a device in question into other talks, which know
 * nothing of that device (R-541). The owner reads it on a card first.
 */
export const carriesOn = (c: Case): boolean =>
  c.a.effect !== 'read' &&
  !c.external &&
  !STAYS.has(c.a.tool) &&
  !STAYS.has(`${c.a.tool}.${c.a.operation}`) &&
  inQuestion(c.t, c.run.id);

/**
 * Step 5. A run that nobody attends, or that the owner did not start, asks like one in `ask` (SEC-022). What is on the
 * free list goes in every mode that reaches this step (R-155).
 */
export function startOf(
  c: Case,
  doubt: Doubt | null,
  access: AccessAnswer | null = null,
): { answer: 'allow' | 'ask'; rules: Fired[] } {
  const { a, run, external } = c;
  if (doubt !== null) return { answer: 'ask', rules: [fired(5, doubt)] };
  if (asksForDesktop(c)) return { answer: 'ask', rules: [fired(5, 'mode.computer')] };
  // Looking into the account of another space sends nothing, but it is not this bot's to do unasked.
  if (!external && c.account !== null && c.account.space !== run.space && mcpServer(a.tool) === null)
    return { answer: 'ask', rules: [fired(5, 'other_space')] };
  if (!external) return { answer: 'allow', rules: [fired(5, `mode.${run.mode}`)] };
  if (startsByItself(c)) return { answer: 'ask', rules: [fired(5, 'full_access.asks.starts')] };
  const free = freeRule(c);
  if (free !== null) return { answer: 'allow', rules: [fired(5, free)] };
  if (access !== null) return byAccess(c, access);
  if (run.mode === 'run_everything') {
    if (isHeldToAsk(c.t, run)) return { answer: 'ask', rules: [fired(5, sharedRule(c) ?? 'ask_first')] };
    if (isNewSinceSigned(c)) return { answer: 'ask', rules: [fired(5, 'full_access.asks.new')] };
    if (run.attended && run.source === 'owner')
      return { answer: 'allow', rules: [fired(5, 'mode.run_everything')] };
    return { answer: 'ask', rules: [fired(5, sharedRule(c) ?? 'unattended_cap')] };
  }
  return { answer: 'ask', rules: [fired(5, sharedRule(c) ?? 'mode.ask')] };
}

/** What the owner chose with full access, attended or not (R-163). */
function byAccess({ a }: Case, access: AccessAnswer): { answer: 'allow' | 'ask'; rules: Fired[] } {
  if (access.goes === 'own')
    return access.asks === undefined
      ? { answer: 'allow', rules: [fired(5, 'full_access.own')] }
      : { answer: 'ask', rules: [fired(5, `full_access.asks.${access.asks}`)] };
  if (access.goes === 'send')
    return { answer: 'allow', rules: access.kinds.map((k) => fired(5, `full_access.send.${k}`)) };
  const shared = a.store === undefined || a.store.access === 'only_owner' ? [] : [`store.${a.store.access}`];
  return {
    answer: 'ask',
    rules: [`full_access.show.${access.because}`, ...shared].map((id) => fired(5, id)),
  };
}

/**
 * It sees and does what the owner would, in any window. So it goes by the mode only in a run that the owner started and
 * nobody else steered, in an app that its class says cannot share or send; else a grant or an approval opens it (R-271).
 */
function asksForDesktop({ a }: Case): boolean {
  if (a.tool !== 'computer' || (a.operation !== 'observe' && a.operation !== 'act')) return false;
  return a.labels.untrusted || a.run.source !== 'owner' || a.canShare !== false;
}
