import { type Reader, actionsWhere } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { placeOf, toolIn } from '../policy/card-words.ts';
import { sendTargetOf } from '../policy/case.ts';
import { XinuError } from '../errors.ts';
import { SEND } from '../outbound/facts.ts';
import { serverToolsRule } from '../policy/registries.ts';
import { mcpServer, names } from '../policy/settings.ts';
import { INVITED, hasStanding } from '../policy/standing-order.ts';
import { TEXT_WORK } from '../policy/text-work.ts';
import type { StandingAct } from '../policy/types.ts';
import { amountText } from '../trackers/values.ts';
import type { Act, Automation, AutomationId } from './automation.ts';

// R-707: "Every Friday mail Mira the report" is one order. The routine names what it does to others each time, so that the
// owner reads it with the routine, orders or signs exactly that, and is asked for nothing of it at its time.

const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};

/** As the policy keeps and compares it. */
export const standingIn = ({ acts = [] }: Pick<Automation, 'acts'>): StandingAct[] =>
  acts.map(({ tool, operation, account = null, to = [], only, text }) => ({
    tool,
    operation,
    account,
    people: to,
    ...(text === undefined ? (only === undefined ? {} : { only }) : { only: { text } }),
  }));

/** The one act whose people nobody knows when it is ordered: they are whoever invites the owner. */
const answers = ({ tool, operation }: Act): boolean =>
  tool === INVITED.tool && operation === INVITED.operation;
const sends = ({ tool, operation }: Act): boolean => tool === SEND.tool && operation === SEND.operation;
/** By which kind of account it is done. */
const kindOf = (act: Act): string =>
  act.text !== undefined
    ? 'apple_messages'
    : sends(act)
      ? (act.to ?? []).every((x) => x.includes('@'))
        ? 'mail'
        : 'slack'
      : act.tool;

/**
 * With the account by its id, as a bot knows it by the name that the owner gave it. Where there is one that can do it, the bot
 * need not name it.
 */
export function withAccounts(r: Reader, acts: readonly Act[], space: string): Act[] {
  return acts.map((act) => {
    if (act.text !== undefined && !TEXT_WORK.open)
      refuse('Scheduled texts are not available yet.', 'acts.text');
    const server = mcpServer(act.tool);
    if (
      act.only !== undefined &&
      server === null &&
      !sends(act) &&
      !answers(act) &&
      act.account === undefined
    )
      return act;
    const all = r
      .prepare(
        `SELECT id, label, kind, json_extract(config, '$.server') AS server FROM accounts
         WHERE space = ? AND state <> 'removing' ORDER BY id`,
      )
      .all([space])
      .filter((x) => (server === null ? x['kind'] === kindOf(act) : `mcp:${String(x['server'])}` === server));
    const plain = (s: string): string => s.trim().toLowerCase();
    const { account: wanted } = act;
    const found =
      wanted === undefined
        ? all
        : all.filter((x) => x['id'] === wanted || plain(String(x['label'])) === plain(wanted));
    const [one, ...more] = found;
    if (one !== undefined && more.length === 0) return { ...act, account: String(one['id']) };
    const known = all.map((x) => `${String(x['label'])} (${String(x['id'])})`).join(', ');
    return refuse(
      known === '' ? 'no account here can do this: it is connected first' : `name one of these: ${known}`,
      'acts.account',
    );
  });
}

/** Refuses what could never match an act of its runs, while the owner is still there. */
export function checkActs({ acts = [], tools }: Pick<Automation, 'acts' | 'tools'>): void {
  for (const act of acts) {
    const { tool, operation, account, to } = act;
    if (act.text !== undefined) {
      const { exact, compose, days, times } = act.text;
      if (
        !sends(act) ||
        (exact !== undefined) === (compose === true) ||
        (days !== undefined && times !== undefined)
      )
        refuse(
          'For Messages give either the exact words or compose, and at most one total in days or times.',
          'acts.text',
        );
    }
    if (!names(tools, tool, operation) && !tools.some((x) => x.split('.', 1)[0] === tool))
      refuse(`${tool} is not among its tools`, 'acts.tool');
    if (tool === SEND.tool && !sends(act)) refuse('a message has the operation send', 'acts.operation');
    if (answers(act) && to !== undefined) refuse('it answers whoever invites, so leave `to` out', 'acts.to');
    if (act.only !== undefined && Object.keys(act.only).length === 0)
      refuse('name at least one limit', 'acts.only');
    if (act.only !== undefined && (sends(act) || answers(act)))
      refuse('name only its people and account', 'acts.only');
    if (act.only === undefined && to === undefined && mcpServer(tool) === null && !answers(act))
      refuse(
        'name whom it reaches in `to`, or leave it out: what reaches nobody else needs no right',
        'acts.to',
      );
    if (account === undefined && (act.only === undefined || mcpServer(tool) !== null))
      refuse('name the account', 'acts.account');
    if (
      sends(act) &&
      kindOf(act) === 'mail' &&
      to?.some((x) => !/^[^\s@<>,;]+@[^\s@<>,;]+$/.test(x)) === true
    )
      refuse('give each of them by the address alone', 'acts.to');
  }
}

/** In words of ours: "Write to mira@example.com from Work". */
export function actWords(r: Reader | undefined, act: Act): string {
  const { tool, operation, account, to = [] } = act;
  const row = r?.prepare('SELECT label FROM accounts WHERE id = ?').get([account ?? '']);
  const from = typeof row?.['label'] === 'string' ? row['label'] : account;
  const people = to.join(', ');
  if (act.text !== undefined) {
    const { exact, days, times, chat } = act.text;
    return [
      `Text ${people}`,
      chat,
      from,
      exact === undefined ? 'Xinu Bot writes the message' : `“${exact}”`,
      days === undefined ? undefined : `for ${days} days`,
      times === undefined ? undefined : `${times} times`,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (sends(act)) return `Write to ${people}${from === undefined ? '' : ` from ${from}`}`;
  if (answers(act)) return `Answer invitations${from === undefined ? '' : ` in ${from}`}`;
  const server = r === undefined ? undefined : serverToolsRule()?.wordsOf(r, tool)?.label;
  const what =
    mcpServer(tool) === null
      ? `Use ${tool} (${operation})${from === undefined ? '' : ` in ${from}`}`
      : `Use “${tool.split(':').slice(2).join(':')}” of ${server ?? from ?? tool}`;
  const { site, pays, installs = [], tells, startsFile } = act.only ?? {};
  return [
    people === '' ? what : `${what} with ${people}`,
    ...(site === undefined ? [] : [`at ${site}`]),
    ...(pays === undefined
      ? []
      : [`pay ${pays.names.join(', ')} up to ${amountText(BigInt(pays.minor), pays.currency)}`]),
    ...installs.map((x) => `install ${x.manager} ${x.name} (${x.version || 'any version'})`),
    ...(startsFile === undefined ? [] : [`start ${startsFile}`]),
    ...(tells === undefined ? [] : [`tell ${tells.bot ?? 'the bot'} about ${tells.what}`]),
  ].join(', ');
}

export interface ActView {
  words: string;
  /** The owner is asked for it each time. */
  asks: boolean;
}
/** The acts of this version to which its routine has no right yet. */
export function newActs(r: Reader, { bot, slug }: AutomationId, a: Pick<Automation, 'acts'>): StandingAct[] {
  return standingIn(a).filter(
    (x) => x.only?.tells !== undefined || !hasStanding(r, { bot, automation: slug }, x),
  );
}
/** Each act of the version in force, and whether the right to it stands. */
export const actsView = (r: Reader, id: AutomationId, { acts = [] }: Pick<Automation, 'acts'>): ActView[] =>
  acts.map((act) => ({
    words: actWords(r, act),
    asks: standingIn({ acts: [act] }).some((x) => !hasStanding(r, { bot: id.bot, automation: id.slug }, x)),
  }));

/** So many sentences stand under a routine. The rest is a number. */
const MOST = 3;
/**
 * What the run, or one below it, has done outside, or may have. The owner's own yes to it makes it no less an act of the
 * run. One that keeps no effect counts as one outside, as it does for the policy.
 */
const OUTSIDE = `run_id IN (SELECT id FROM runs WHERE root_id = ?)
  AND state IN ('dispatched', 'confirmed', 'unconfirmed')
  AND ifnull(facts ->> 'effect', 'external_effect') NOT IN ('read', 'internal_write')`;

export const hasActed = (r: Reader, runId: string): boolean => actionsWhere(r, OUTSIDE, [runId]).length > 0;

/** The same in words of code, from the rows of the acts: what kind, and who gets it. No word of a model is in it. */
export function actsOf(r: Reader, runId: string): string[] {
  const times = new Map<string, number>();
  for (const a of actionsWhere(r, OUTSIDE, [runId])) {
    const line = lineOf(r, a);
    times.set(line, (times.get(line) ?? 0) + 1);
  }
  const all = [...times].map(([line, n]) => (n === 1 ? `${line}.` : `${line}, ${n} times.`));
  const left = all.length - MOST;
  return left <= 0 ? all : [...all.slice(0, MOST), `And ${left} more.`];
}

const SENT = { mail: 'a mail', slack: 'a Slack message', text: 'a text', x: 'a post on X' } as const;

function lineOf(r: Reader, a: Action): string {
  const isSure = a.state === 'confirmed';
  const send = sendTargetOf(a.target);
  const people = placeOf(JSON.stringify(a.target), JSON.stringify(a.facts));
  const said = (as: string): string => (people === undefined ? '' : `${as} ${people}`);
  if (send !== null || a.tool === 'draft_message') {
    // Of one whose content was deleted nobody can say any more what it was.
    const what = send === null ? 'a message' : SENT[send.channel];
    return `${isSure ? 'Sent' : 'May have sent'} ${what}${said(' to')}`;
  }
  // A tool of a server has the one operation `call`, which says nothing.
  const what = a.operation === 'call' ? toolIn(r, a.tool) : `${toolIn(r, a.tool)}, ${a.operation}`;
  return `${isSure ? 'Did' : 'May have done'} something outside: ${what}${said(', for')}`;
}
