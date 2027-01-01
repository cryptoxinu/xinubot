import { sha256Hex, canonicalJson } from '@xinu/proto/signing';
import type { JsonObject } from '@xinu/proto';
import { isOwnMac } from '../desk/own-mac.ts';
import { inQuestion } from '../engine/in-question.ts';
import { attendedTime } from '../engine/periods.ts';
import { automationWork } from '../engine/registry.ts';
import { type Reader, atReset, findRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { isOfFew, isWithinDay } from './calendar-limits.ts';
import type { Case } from './case.ts';
import { type WHILE_CLOSED, clockStopsWork } from './closed-app.ts';
import { sinkOf } from './disclosure.ts';
import { isHeldToAsk } from './access.ts';
import { freeRule, sharedRule } from './free-list.ts';
import { BOTS_OWN, BY_OTHER_TOOL, NOT_ORDERED, ON_ORDER, OTHER_TOOL } from './hard-blocks.data.ts';
import { hardBlocks } from './hard-blocks.ts';
import {
  type AccessAnswer,
  isNewSinceSigned,
  goesUnopened,
  isUnaskedPicture,
  leavesOwner,
  mayNotComeBack,
  movesRows,
  runsBrought,
  startsByItself,
} from './kinds.ts';
import type { HEARD_OPEN } from './heard.ts';
import { isWithinReplies } from './reply-limits.ts';
import { findMandate, inForce } from './mandates/rows.ts';
import { neededFacts, unattendedGate } from './registries.ts';
import { theirMessages } from '../memory/pass/own-messages.ts';
import { isAlsoAsked } from './owners-run.ts';
import { bareSubject } from './readers.ts';
import { holdsHealth, ofHealthRun } from '../tools/labels.ts';
import { automationForbidsTools, isLocalOnly, mcpServer, names, settingOf, toolsOf } from './settings.ts';
import type { Decision } from './types.ts';
import { refusalFor } from './untold.ts';

export type Fired = Decision['rules'][number];
const fired = (step: Fired['step'], ruleId: string): Fired => ({ step, ruleId });

/** Writes that only speak to the owner, or keep what the owner said from others, and so go on in `read_only`. */
const TO_OWNER = new Set(['ask_owner', 'ask_secret', 'send_card', 'vault_catch']);
/** Looking for a tool gives none. */
const ALWAYS_THERE = new Set([...TO_OWNER, 'tool_search']);
/** A run below takes the label along, and what it answers has it too. */
const BELOW = new Set(['consult_bot', 'spawn_task']);
/**
 * What only looks on this host. A search of a mailbox or of a page would carry the number out in its words, so a tool that
 * is not here is closed to a run that has one, and so is every new tool until somebody puts it here (R-642).
 */
const LOOKS_HERE = new Set([
  ...['health_numbers', 'memory', 'session_search', 'files', 'doc', 'sheet', 'look', 'file_job', 'find_file'],
  ...['skill', 'task', 'tracker', 'schedule'],
]);

/** A refusal of an action that has no subject names its exact target. */
export const exactTarget = (target: JsonObject): JsonObject => ({
  kind: 'exact',
  targetSha256: sha256Hex(canonicalJson(target)),
});

const HARD = 'hard.';
const opens = (rule: Fired): boolean => Object.hasOwn(ON_ORDER, nameOf(rule));
/** Every hard block that this action meets, one that no order opens before the others. */
export const hardRules = (c: Case, dataRoot: string): Fired[] =>
  hardBlocks(c, dataRoot)
    .map((name) => fired(1, `${HARD}${name}`))
    .toSorted((a, b) => Number(opens(a)) - Number(opens(b)));
/** Whether an order of the owner brings a sheet for what meets these (R-711). A tool that cannot do it brings none. */
export const opensOnOrder = (c: Case, rules: readonly Fired[]): boolean =>
  rules.length > 0 && rules.every(opens) && !OTHER_TOOL.has(c.a.tool);
/**
 * It is of a form whose whole sheet the owner has signed, with the word of its button and what the page says of money. That
 * is their order, so no model is asked for one. The press still has a card of its own.
 */
export const isOfSignedForm = (r: Reader, { subjects }: Pick<Case, 'subjects'>): boolean =>
  subjects.some(
    (s) =>
      s.kind === 'errand' &&
      r
        .prepare(
          `SELECT 1 FROM grants WHERE state = 'in_force' AND json_extract(subject, '$.kind') = 'errand'
             AND json_extract(subject, '$.digest') = ?`,
        )
        .get([s.digest]) !== undefined,
  );

/** The hard blocks that stand on the sheet of a stored action. Any other one still blocks it. */
export const onSheet = ({ rules }: Pick<Decision, 'rules'>): Fired[] => rules.filter((r) => r.step === 1);

/** A device at home, the one sheet that offers "always" (R-732). */
export const isHomeSheet = (rules: readonly Fired[]): boolean =>
  rules.length > 0 && rules.every((r) => nameOf(r) === 'home_device');
const nameOf = ({ ruleId }: Fired): string => ruleId.slice(HARD.length);
/** What the bot is told of such a block, and null where it says no more than its name. */
export function hardRefusal(rules: readonly Fired[], tool = ''): string | null {
  const [rule] = onSheet({ rules: [...rules] });
  if (rule === undefined) return null;
  const why = OTHER_TOOL.has(tool) ? BY_OTHER_TOOL : NOT_ORDERED;
  // A device at home opens in the browser alone, too.
  const isElsewhere = opens(rule) || (tool === 'web_fetch' && nameOf(rule) === 'private_address');
  return BOTS_OWN[nameOf(rule)] ?? (isElsewhere ? why : null);
}

/**
 * Steps 1 to 3: the rule that blocks this action, or null. `signed`: the owner approved this exact action, so the
 * silence limit does not speak of it (rule 27). `sheet`: the hard blocks that the owner is asked about, or was.
 */
export function blockOf(
  c: Case,
  o: { dataRoot: string; signed: boolean; sheet?: readonly Fired[] },
): Fired | null {
  const [hard] = hardRules(c, o.dataRoot).filter((r) => o.sheet?.some((s) => s.ruleId === r.ruleId) !== true);
  if (hard !== undefined) return hard;
  // A tool that nobody described could forget the very fact that would stop it.
  if (neededFacts(c.where) === undefined) return fired(1, 'hard.facts');
  return refusalOf(c) ?? workBlock(c) ?? settingBlock(c) ?? (o.signed ? null : silence(c));
}

/** Step 2: an action that the owner refused for good. */
function refusalOf(c: Case): Fired | null {
  const { a, t } = c;
  const mine = new Set([...c.subjects.map(bareSubject), exactTarget(a.target)].map((s) => canonicalJson(s)));
  const id = refusalFor(t, { tool: a.tool, operation: a.operation, bot: a.run.bot }, mine);
  return id === null ? null : fired(2, `denial.${id}`);
}

/** Step 2, too: a rule that the owner gave for this work forbids it. No signature on the action lifts that. */
function workBlock({ work }: Case): Fired | null {
  const id = work?.answer === 'block' ? work.ruleIds[0] : undefined;
  return id === undefined ? null : fired(2, id);
}

/** Step 3. */
function settingBlock(c: Case): Fired | null {
  const { a, t, run, external } = c;
  const { tool, operation } = a;
  const sink = sinkOf(c)?.kind;
  if (isOfHealth(c) && !staysWithNumbers(c)) return fired(3, 'health.stays');
  if ((sink === 'listed_search' || sink === 'listed_reader') && staysHere(c))
    return fired(3, 'setting.local_only');
  if (settingOf(t, { bot: run.bot, space: run.space, tool, operation }) === 'block')
    return fired(3, 'setting.block');
  if (run.mode === 'read_only' && a.effect !== 'read' && !(TO_OWNER.has(tool) && !external))
    return fired(3, 'mode.read_only');
  if (c.account !== null && (c.account.paused || c.account.removing)) return fired(3, 'account.paused');
  if (!mayUse(c, run.bot)) return fired(3, 'bot_permission');
  if (!inAutomation(c)) return fired(3, 'automation_tools');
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

/** Whether this run has a number from Apple Health before it, or something that was made with one (R-642). */
const isOfHealth = ({ a, t, run }: Case): boolean =>
  holdsHealth(a.labels) || holdsHealth(ofHealthRun(t, run.id));
/** Such a run looks things up in here and speaks to the owner. It saves nothing and asks nobody outside. */
const staysWithNumbers = (c: Case): boolean =>
  ALWAYS_THERE.has(c.a.tool) ||
  BELOW.has(c.a.tool) ||
  (LOOKS_HERE.has(c.a.tool) &&
    !c.external &&
    c.a.effect === 'read' &&
    c.account === null &&
    sinkOf(c) === null);

/** Whether anything in this context belongs to a space whose text goes to no search and no page reader (R-266). */
const staysHere = (c: Case): boolean =>
  [c.run.space, ...c.a.labels.spaces].some((space) => isLocalOnly(c.t, space));

/**
 * What an automation began has the tools that its version names, what tells the owner, and the little that the owner can ask
 * for while it is at work. So has all below it.
 */
function inAutomation(c: Case): boolean {
  const { a, t, run } = c;
  if (automationForbidsTools(t, run)) return false;
  const root = run.rootId === run.id ? run : findRun(t, run.rootId);
  const work = root === null ? null : automationWork(t, root);
  if (work?.isOver === true) return false;
  return (
    work === null ||
    ALWAYS_THERE.has(a.tool) ||
    names(work.tools, a.tool, a.operation) ||
    isAlsoAsked(t, run.id, a.tool, a.operation)
  );
}

/** A server's tools are the bot's only when it may use the server, reads included (L28a). */
function mayUse(c: Case, bot: string): boolean {
  if (!c.external && mcpServer(c.a.tool) === null) return true;
  const tools = toolsOf(c.t, bot);
  return tools === null || names(tools, c.a.tool, c.a.operation);
}

/** Rule 27: nobody is there, and the owner has been silent for too long, or the clock cannot say for how long (rule 26). */
function silence(c: Case): Fired | null {
  if (!c.external || c.run.attended) return null;
  if (clockStopsWork(c.t, c.now, c.run)) return fired(3, 'clock');
  return unattendedGate()(c.run, c.t, actOf(c)) ? null : fired(3, 'silence_limit');
}
/** The same for one act each time that it is judged. */
function actOf({ a, run }: Case): string {
  const { tool, operation, target } = a;
  return sha256Hex(canonicalJson({ run: run.id, tool, operation, target, payload: sha256Hex(a.payload) }));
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
    // Only a reset starts empty: the other sessions open with what the one before them left.
    const row = r
      .prepare(
        `SELECT 1 AS n FROM messages m LEFT JOIN devices d ON d.id = m.device_id
         WHERE m.role = 'owner' AND ifnull(d.kind, 'cli') = 'cli' AND (m.run_id = ?1 OR (m.thread_id = ?2
           AND m.n > ${atReset('?2')}))
           -- What a device wrote that was never the owner's is in no run that begins after they have said so.
           AND ifnull(d.out_run >= (SELECT rowid FROM runs WHERE id = ?1), 1) LIMIT 1`,
      )
      .get([at.id, at.threadId]);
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
    .prepare("SELECT source FROM messages WHERE run_id = ? AND role = 'owner' ORDER BY n LIMIT 1")
    .get([root.id]);
  return first?.['source'] === 'owner';
}
/**
 * Whether the owner has written something in this work themself: what they send joins a run that is at work, also one that
 * began by itself. It says that there are words to read, and never that an act is ordered: `ownerOrder` says that.
 */
export const hasOwnersWord = (r: Reader, run: Run): boolean =>
  theirMessages(r, { runs: [run.id, run.rootId] }, { most: 1 }).length > 0;
/** The same, and nobody else had a word in it: no command line, and no device that is not theirs (R-264, R-541). */
export const isFromOwner = (r: Reader, run: Run): boolean =>
  hasOwnersWord(r, run) && doubtOf(r, run) === null;

/**
 * Writes of a run that stay in its own talk or workspace, and those that only bring the owner something to decide. By the
 * tool, or by the tool and its operation. Any other is read in other talks later.
 */
const STAYS = new Set([
  ...['ask_owner', 'send_card', 'files_write', 'sheet', 'doc', 'shell', 'house.act'],
  ...['memory.forget_request', 'bot_admin.propose_edit', 'bot_admin.export', 'skill_admin.propose'],
  ...[
    'mandate.propose',
    'skill_admin.learn',
    'bot_admin.design',
    'bot_admin.take_task',
    'picture',
    'plug_in.add',
  ],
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
  doubt: Doubt | typeof WHILE_CLOSED | typeof HEARD_OPEN | null,
  access: AccessAnswer | null = null,
): { answer: 'allow' | 'ask'; rules: Fired[] } {
  const { a, run, external } = c;
  if (doubt !== null) return { answer: 'ask', rules: [fired(5, doubt)] };
  if (asksForDesktop(c)) return { answer: 'ask', rules: [fired(5, 'mode.computer')] };
  // Looking into the account of another space sends nothing, but it is not this bot's to do unasked.
  if (!external && c.account !== null && c.account.space !== run.space && mcpServer(a.tool) === null)
    return { answer: 'ask', rules: [fired(5, 'other_space')] };
  if (runsBrought(c)) return { answer: 'ask', rules: [fired(5, 'full_access.asks.brought')] };
  if (!external) return { answer: 'allow', rules: [fired(5, `mode.${run.mode}`)] };
  if (startsByItself(c)) return { answer: 'ask', rules: [fired(5, 'full_access.asks.starts')] };
  if (leavesOwner(c)) return { answer: 'ask', rules: [fired(5, 'full_access.asks.sends')] };
  if (movesRows(c)) return { answer: 'ask', rules: [fired(5, 'full_access.asks.rows')] };
  if (goesUnopened(c)) return { answer: 'ask', rules: [fired(5, 'full_access.asks.place')] };
  if (mayNotComeBack(c)) return { answer: 'ask', rules: [fired(5, 'full_access.asks.not_kept')] };
  if (isUnaskedPicture(c)) return { answer: 'ask', rules: [fired(5, 'picture.unasked')] };
  if (run.mandate !== undefined) return ofMandate(c, run.mandate);
  const free = freeRule(c);
  if (free !== null) return { answer: 'allow', rules: [fired(5, free)] };
  if (c.isLeftBehind) return { answer: 'ask', rules: [fired(5, sharedRule(c) ?? 'device_gone')] };
  if (access?.goes !== 'show' && (access !== null || run.mode === 'run_everything') && !isWithinDay(c))
    return { answer: 'ask', rules: [fired(5, MANY)] };
  const goesByRules = access === null ? run.mode === 'run_everything' : access.goes === 'send';
  if (goesByRules && !isWithinReplies(c, isBegunByOwner)) return { answer: 'ask', rules: [fired(5, UNSEEN)] };
  if (access !== null) return byAccess(c, access);
  if (run.mode === 'run_everything') {
    if (isHeldToAsk(c.t, run)) return { answer: 'ask', rules: [fired(5, sharedRule(c) ?? 'ask_first')] };
    if (isNewSinceSigned(c)) return { answer: 'ask', rules: [fired(5, 'full_access.asks.new')] };
    if (run.attended && run.source === 'owner')
      return { answer: 'allow', rules: [fired(5, 'mode.run_everything')] };
    return { answer: 'ask', rules: [fired(5, sharedRule(c) ?? 'unattended_cap')] };
  }
  const isOver = run.attended && !isOfFew(c);
  return { answer: 'ask', rules: [fired(5, sharedRule(c) ?? (isOver ? MANY : 'mode.ask'))] };
}
/** So many changes of the owner's calendar went without a question that this one asks (R-608). */
const MANY = 'calendar.many';
/** No more messages of this day go without being shown (R-164). */
const UNSEEN = 'send.replies_per_day';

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
 * Work of a mandate does outside what its sheet names, and nothing by its mode or because it is free: a change of the
 * owner's own things goes where the sheet says that it may write, and all else needs a term (R-153, point 5).
 */
function ofMandate(c: Case, mandate: string): { answer: 'allow' | 'ask'; rules: Fired[] } {
  const free = freeRule(c);
  const isNamed = free !== null && mayWrite(c, mandate);
  return isNamed
    ? { answer: 'allow', rules: [fired(5, free)] }
    : { answer: 'ask', rules: [fired(5, sharedRule(c) ?? 'mandate.sheet')] };
}
function mayWrite(c: Case, mandate: string): boolean {
  const m = findMandate(c.t, mandate);
  if (m?.space !== c.run.space || !inForce(c.t, mandate, attendedTime(c.t, c.now))) return false;
  const places = [
    ...(c.a.store === undefined ? [] : [c.a.store.place ?? c.a.store.ref]),
    ...(c.account === null ? [] : [`account:${c.account.id}`]),
    ...c.subjects.flatMap((s) => (s.kind === 'folder' ? [`folder:${s.folderId}`] : [])),
  ];
  return places.some((p) => m.reach.writes.includes(p));
}

/**
 * It sees and does what the owner would, in any window. So it goes by the mode only in a run that the owner started and
 * nobody else steered, in an app that its class says cannot share or send; else a grant or an approval opens it (R-271).
 */
function asksForDesktop({ a }: Case): boolean {
  if (a.tool !== 'computer' || (a.operation !== 'observe' && a.operation !== 'act')) return false;
  // In a Mac of its own there is nothing of the owner's to see, and a step with weight says so by its risks (R-681).
  if (isOwnMac(a.machine)) return false;
  return a.labels.untrusted || a.run.source !== 'owner' || a.canShare !== false;
}
