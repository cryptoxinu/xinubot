import type { JsonObject, Labels, VaultPlace } from '@xinu/proto';
import { SPACE_NAMES } from '../bots/names.ts';
import { shownHandle } from '../connectors/shared/handles.ts';
import { depthOf } from '../engine/links.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { handleOf, recipientsOf, sendTargetOf } from './case.ts';
import { isFirstContact } from './correspondents.ts';
import type { DuplicateRule } from './duplicates.ts';
import { floorSentence } from './floor.data.ts';
import { toldServer } from './grants.ts';
import { listens } from './free-list.ts';
import { ON_ORDER } from './hard-blocks.data.ts';
import { oddCharacters, visible } from './odd-characters.ts';
import { PROTECTION } from '../protection/open.ts';
import { likeKnown } from '../protection/who-writes.ts';
import { OUTSIDE } from '../tools/labels.ts';
import { amountText } from '../trackers/values.ts';
import { WORK } from './asks.ts';
import { serverToolsRule, workRules } from './registries.ts';
import { mcpServer } from './settings.ts';
import { PURCHASE } from './routine-pays.ts';
import type { LabelStore, Payment, StoredFacts } from './types.ts';
import { overAt } from '../vault/expiry.ts';
import { elsewhere, placeWords } from '../vault/use/elsewhere.ts';
import { insideQuotes, outsideName } from './outside-name.ts';

/** Words of a tool, a server or a sender are cut here in a sentence of the card. */
const MAX_WORDS = 80;
/** Of the people whom the owner has written to before. */
const SHOWN = 5;

const OTHER_RULES: Readonly<Record<string, string>> = {
  'mode.ask': 'Your mode asks before anything has an effect outside.',
  'mode.computer': 'This app could reach somebody, or what the bot read could have steered it.',
  other_space: 'This looks into an account of another space.',
  device_gone: 'The device that began this was removed, so this asks.',
  unattended_cap: 'Nobody was there, so this asks.',
  'calendar.many': 'Many changes of your calendar went without a question already, so this one asks.',
  'send.replies_per_day': 'By your rules no more messages go out today without being shown to you.',
  'picture.unasked': 'Words from outside may have asked for this picture, and it costs money.',
  ask_first: 'You chose "Ask first", so this asks whatever its mode is.',
  cli_cap: 'A command line had a word in this chat, so everything with an effect outside asks.',
  while_closed: 'This was asked while your app was closed.',
  'mandate.sheet': 'The mandate of this work does not say that it may do this.',
  'full_access.show.kind.known': 'You want to see messages to people you have written to first.',
  'full_access.show.kind.wrote_first': 'You want to see messages to people who wrote to you first.',
  'full_access.show.kind.new': 'This goes to somebody new, and you want to see that first.',
  'full_access.show.kind.group': 'This goes to a group, and you want to see that first.',
  'full_access.show.kind.public': 'This is public, and you want to see that first.',
  'full_access.show.kind.site': 'This goes to a site, and you want to see that first.',
  'full_access.asks.not_kept': 'This cannot be undone.',
  'full_access.asks.starts': 'Something could start this file by itself.',
  'full_access.asks.sends': 'Opened in its app, this file hands values to a service.',
  'full_access.asks.rows':
    'Rows go from this sheet or change places in it, and you see which ones each time.',
  'full_access.asks.brought': 'This runs something that came from outside. You see what stands in it.',
  'full_access.asks.place': 'You have opened no folder there for writing, so your yes opens this one place.',
  'full_access.asks.new': 'This is new since you turned on full access.',
  'full_access.show.draft': 'The draft did not pass every check, so you see it first.',
  'full_access.show.text': 'You have not signed for texts to this person, so this asks.',
  heard_open: 'This was heard in the room, so anybody could have said it.',
  device_cap:
    'A device that you have not called yours had a word in this chat, so what goes outside or is kept for later asks.',
  'grant.limit': 'A grant fits, but its limit is reached.',
  'errand.site': 'This asks once before anything is looked up on this site.',
  'tight.untrusted': 'This run has read something from outside, and it is not certain that you ordered this.',
  'tight.typed': 'This is more text than a bot may write to a site that you did not name.',
  'tight.disclosure': 'This could tell others something private.',
  'tight.control': 'Code could not tell what this control does.',
  'tight.place':
    'This chat holds what lies around you, and the bot wrote this itself. You see all of it before it goes out.',
  'look.not_asked': 'You have a second model look at this, and it thinks that you did not ask for this.',
  'look.wrong_receiver':
    'You have a second model look at this, and it thinks that this goes to somebody else than you meant.',
  'look.private':
    'You have a second model look at this, and it thinks that this tells more than the receiver needs.',
  'look.harm':
    'You have a second model look at this, and it thinks that this could cost you something that you did not say.',
  'look.unsure': 'You have a second model look at this, and it was not sure.',
  'look.nobody': 'You have a second model look at this, and none has answered.',
};

export type Rules = Action['decision']['rules'];
export interface Said {
  summary: string;
  rule: string;
  taintSource?: string;
  disclosure?: string;
}

const whole = (words: string): string => `"${insideQuotes(words)}"`;
/** Somebody else's words in a sentence of ours: marked as such, on one line, and never long enough to push it away. */
export function quoted(words: string): string {
  const one = insideQuotes(words);
  return `"${one.length > MAX_WORDS ? `${one.slice(0, MAX_WORDS)}…` : one}"`;
}
/** A name that code gave needs no marks. */
const nameOf = (words: string): string => (/^[\w:./-]{1,80}$/.test(words) ? words : quoted(words));

/** A server by what the owner knows of it, or null for what is none or is gone. */
function serverIn(r: Reader, ref: string): string | null {
  const s = serverToolsRule()?.wordsOf(r, ref) ?? null;
  if (s === null) return null;
  const as = s.signedInAs === undefined ? '' : `, signed in as ${quoted(s.signedInAs)}`;
  return `${quoted(outsideName(s.label))} (${visible(s.host)}${as})`;
}
/** A tool of a server is named with the server; its own name comes from a stranger. */
export function toolIn(r: Reader, tool: string): string {
  const server = mcpServer(tool) === null ? null : serverIn(r, tool);
  return server === null ? nameOf(tool) : `${nameOf(tool.split(':').slice(2).join(':'))} of ${server}`;
}

/**
 * What a file would do, or what a picture costs, that no word given before answers. The card says that, and what the run
 * has read beside it.
 */
const OF_ITSELF = new Set([
  ...['full_access.asks.starts', 'full_access.asks.sends', 'full_access.asks.rows'],
  'picture.unasked',
  'full_access.asks.brought',
]);

/** Every condition that asks for a signature on this exact action, an earlier copy first; else the one rule that asked. */
export function askedBy(rules: Rules, copies: readonly DuplicateRule[]): string[] {
  // That others can read the place is never left out, whatever else asks.
  const shared = rules.flatMap((r) => (r.ruleId.startsWith('store.') ? [r.ruleId] : []));
  // What only an order of the owner has brought here is said before all else (R-711).
  const ordered = rules.filter((r) => r.step === 1).map((r) => r.ruleId);
  const floor = new Set([...copies, ...rules.filter((r) => r.step === 4).map((r) => r.ruleId)]);
  if (floor.size > 0)
    return [
      ...ordered,
      ...[...floor].sort((a, b) => Number(b.startsWith('dup.')) - Number(a.startsWith('dup.'))),
      ...shared,
    ];
  const first =
    rules.find((r) => OF_ITSELF.has(r.ruleId)) ??
    rules.find((r) => r.step === 7) ??
    rules.find((r) => r.ruleId === 'grant.limit') ??
    rules.find((r) => r.step === 5);
  return [...new Set([...ordered, ...(first === undefined ? [] : [first.ruleId, ...shared])])];
}

interface Receiver {
  /** A domain in other letters stands there in both of its forms: that in which it goes out, and that which people read. */
  handle: string;
  fields: string[];
  isNew: boolean;
}

/** Letters that look like others are seen for what they are only beside the plain name of their domain. */
const readable = (handle: string): string =>
  handle.includes('@') ? shownHandle({ kind: 'email', value: handle }) : handle;

/** Who gets it, by the field in which they stand, and whether anything was ever sent there. */
function receiversOf(r: Reader, a: Action): Receiver[] {
  const send = sendTargetOf(a.target);
  const stated = a.facts.recipients ?? [];
  const fields = new Map<string, string[]>();
  if (send?.channel === 'mail')
    for (const [field, handles] of [
      ['To', send.to],
      ['Cc', send.cc],
      ['Bcc', send.bcc],
    ] as const)
      for (const one of handles) {
        const h = handleOf(one);
        fields.set(h, [...(fields.get(h) ?? []), field]);
      }
  // Who wrote in the thread counts only where the judgement believed it.
  const wrote = a.decision.rules.some((x) => x.ruleId === 'floor.first_contact')
    ? []
    : (a.facts.repliedTo ?? []);
  return recipientsOf(send, stated).map(({ account, handle }) => ({
    ...{ handle: readable(handle), fields: [...new Set(fields.get(handle) ?? [])] },
    isNew: isFirstContact(r, account, handle, wrote),
  }));
}

const shown = ({ handle, fields }: Receiver): string =>
  fields.length === 0 ? visible(handle) : `${visible(handle)} (${fields.join(', ')})`;

/** A new address that looks like one the owner knows stands beside that one. */
function takenFor(r: Reader, a: Action, strangers: readonly Receiver[]): string[] {
  const space = findRun(r, a.runId)?.space;
  if (space === undefined || !PROTECTION.open) return [];
  return strangers.flatMap((x) => {
    const like = likeKnown(r, space, x.handle);
    return like === null
      ? []
      : [`${visible(x.handle)} looks like ${visible(like)}, whom you know, and it is another address.`];
  });
}

/** Those to whom nothing was ever sent stand first and are never cut (SEC-036). */
function peopleIn(receivers: readonly Receiver[]): string[] {
  const strangers = receivers.filter((x) => x.isNew);
  const known = receivers.filter((x) => !x.isNew);
  return [
    ...(strangers.length === 0 ? [] : [`New: ${strangers.map(shown).join(', ')}.`]),
    ...(known.length === 0 ? [] : [`To: ${firstOf(known.map(shown))}.`]),
  ];
}

const sizeOf = (text: string): string => {
  const [n, lines] = [[...text].length, text.split(/\r\n|[\n\r]/).length];
  return `${n} ${n === 1 ? 'character' : 'characters'} in ${lines} ${lines === 1 ? 'line' : 'lines'}.`;
};

/** The owner's own rule for some work, in their words. */
function ofRule(r: Reader, ruleId: string): string {
  const said = workRules()?.wordsOf(r, ruleId) ?? null;
  // Never cut: what a rule makes an exception of can stand at its end.
  return said === null
    ? 'You gave a rule for this work that asks first.'
    : 'sentence' in said
      ? `For ${quoted(said.work)}: ${said.sentence}.`
      : [
          `Your rule for ${quoted(said.work)}: ${whole(said.rule)}`,
          ...(said.unsure === undefined ? [] : [said.unsure]),
        ].join(' ');
}

/** What does not even ask. */
const BLOCKS: Readonly<Record<string, string>> = {
  'account.paused': 'This account is paused.',
  silence_limit: 'You have not been here for a while, so nothing goes out until you are.',
};
/** Why the rules left something with the owner that has no card of its own to ask on: a draft lies on its own one. */
export function whyHeld(r: Reader, { answer, rules }: Pick<Action['decision'], 'answer' | 'rules'>): string {
  const ids = answer === 'block' ? rules.map((x) => x.ruleId) : askedBy(rules, []);
  const said = ids.map((id) =>
    id.startsWith(WORK)
      ? ofRule(r, id)
      : answer === 'block'
        ? (BLOCKS[id] ?? 'A rule of yours does not allow it.')
        : (OTHER_RULES[id] ?? floorSentence(id)),
  );
  return [...new Set(said)].join(' ');
}

function payingWords({ names, minor, currency, by }: Payment): string {
  const to = names[0] === undefined ? '' : ` to ${quoted(names[0])}`;
  const how = by === undefined ? '. Nobody has said with what it is paid' : ` with ${quoted(by)}`;
  return `This pays ${amountText(BigInt(minor), currency)}${to}${how}.`;
}

/** What the card says of an action in words of code. What others chose is quoted, and looked at for odd characters. */
export function wordsFor(
  r: Reader,
  a: Action,
  o: {
    text: string | null;
    asked: readonly string[];
    sources: ReturnType<LabelStore['read']>['sources'];
    /** As the owner calls it. */
    botName: string;
  },
): Said {
  const source = broughtBy(o.sources);
  const others = [
    ...[a.tool, a.operation, a.facts.typed?.origin ?? '', a.facts.sink?.names ?? ''],
    ...[...a.labels.privateSources, source?.tool ?? '', source?.stepId ?? ''],
  ];
  const receivers = receiversOf(r, a);
  const strangers = receivers.filter((x) => x.isNew);
  const sentence = (ruleId: string): string => {
    if (ruleId === 'floor.first_contact' && strangers.length > 0)
      return `Nothing was ever sent to ${strangers.map(shown).join(', ')} before.`;
    const place = a.facts.store?.ref ?? '';
    const name = place === '' ? 'this place' : quoted(place);
    if (ruleId === 'late.changed')
      return `This is different since you were first asked. ${(a.facts.changed ?? []).join(' ')}`.trim();
    if (ruleId === 'store.shared') return `Others can read ${name}, so this asks.`;
    if (ruleId === 'store.unknown') return `Nobody could tell who else can read ${name}, so this asks.`;
    const { pays } = a.facts;
    if (ruleId === PURCHASE.ruleId && pays !== undefined) return payingWords(pays);
    return OTHER_RULES[ruleId] ?? ON_ORDER[ruleId.replace(/^hard\./, '')] ?? floorSentence(ruleId);
  };
  // The owner's own words say which rule it is. One rule can ask for the act and for the place.
  const ofWork = o.asked.filter((id) => id.startsWith(WORK)).map((id) => ofRule(r, id));
  const { subject } = a.facts;
  const isErrand = o.asked[0] === 'errand.site' && subject?.kind === 'site';
  const site = isErrand ? (URL.parse(subject.origin)?.host ?? subject.origin) : '';
  const kept = keptThing(r, a, nameOf(o.botName)) ?? listening(a, nameOf(o.botName));
  return {
    summary: [
      // A tool of a server has the one operation `call`, which says nothing.
      isErrand
        ? `Let ${nameOf(o.botName)} search on ${nameOf(site)}? This covers searching, filters and results there. Booking, paying and sending still ask.`
        : kept !== null
          ? kept
          : a.operation === 'call' && mcpServer(a.tool) !== null
            ? `${toolIn(r, a.tool)}.`
            : `${toolIn(r, a.tool)}: ${nameOf(a.operation)}.`,
      ...givenBy(r, a),
      ...crossingOf(a.target),
      ...tellingOf(a.target),
      ...peopleIn(receivers),
      ...takenFor(r, a, strangers),
      ...(o.text === null || isErrand || kept !== null ? [] : [sizeOf(o.text)]),
      ...oddCharacters(o.text ?? '', { target: a.target, words: others }),
    ].join(' '),
    rule: [
      ...new Set(ofWork),
      ...o.asked.filter((id) => !id.startsWith(WORK)).map((id) => `${sentence(id)} (${id})`),
      ...(o.text === null ? ['It cannot be shown whole, so it can only be refused.'] : []),
    ].join(' '),
    ...taintIn(r, a.labels, o.sources),
    ...disclosureOf(r, a),
  };
}

/** What the owner is asked before a Mac of theirs listens to the room (R-680). Null: this is no such act. */
const listening = (a: Action, bot: string): string | null =>
  listens(a)
    ? `Let ${bot} take notes of a meeting? Your Mac then listens and writes down what is said there.`
    : null;
/** What the owner is asked where a bot uses something out of their vault (L82). Null: this is no such act. */
function keptThing(r: Reader, { tool, target, expiresAt }: Action, bot: string): string | null {
  const { item, place } = target as { item?: unknown; place?: Partial<Record<string, unknown>> };
  if (!['sign_in', 'vault', 'buy'].includes(tool) || typeof item !== 'string' || place === undefined)
    return null;
  const { origin, prefix, handle } = place;
  const more = keptFor(r, item, place as unknown as VaultPlace) + overAt(r, item, expiresAt);
  if (Array.isArray(prefix))
    return `Let ${bot} give something out of your vault to a command on your Mac? The command can read it. The bot hears only how it ended: what it prints or writes is thrown away.${more}`;
  if (typeof handle === 'string')
    return `Let ${bot} send something out of your vault to ${nameOf(handle)}, in one message? The bot never sees it. Whoever gets it can read it from then on.${more}`;
  if (place['kind'] === 'document')
    return `Let ${bot} write something out of your vault into a copy of ${nameOf(String(place['name']))}? The copy is kept in your vault, and the bot sees neither.${more}`;
  if (place['kind'] === 'reader') {
    const by = nameOf(String(place['name']));
    return `Let ${bot} read something out of your vault? ${by} gets it for this one answer. In the chat it stays closed, and it is not kept.${more}`;
  }
  if (typeof origin !== 'string') return null;
  const at = nameOf(URL.parse(origin)?.host ?? origin);
  if (tool === 'buy')
    return `Let ${bot} pay at ${at} with the card that you keep? The bot never sees its number. What is bought and the whole sum stand below, as the page of the shop has them.${more}`;
  return tool === 'sign_in'
    ? `Let ${bot} sign in to ${at} with the login that you keep? The bot never sees it.${more}`
    : `Let ${bot} send something out of your vault to ${at}? The bot never sees it.${more}`;
}
/** Two addresses can look the same in plain letters, so the one that the owner keeps it for stands beside this one. */
function keptFor(r: Reader, item: string, place: VaultPlace): string {
  const places = r.prepare('SELECT places FROM vault_items WHERE id = ?').get([item])?.['places'];
  const others = elsewhere(JSON.parse(String(places ?? '[]')) as VaultPlace[], place);
  if (others.length === 0) return '';
  return ` You keep it for ${firstOf(others.map((p) => nameOf(placeWords(p))))}. This is another place.`;
}

/** What brought text from outside, before what was only read in the owner's own folders. */
const broughtBy = <S extends { label: string }>(sources: readonly S[]): S | undefined =>
  sources.find((s) => s.label === OUTSIDE) ?? sources.find((s) => s.label === 'untrusted');
/** Of an action that a run below another one wants: who acts, for whom, and where the work began (L14, rule 9). */
function givenBy(r: Reader, a: Action): string[] {
  const run = findRun(r, a.runId);
  if (run === null || depthOf(run) === 0) return [];
  const above = run.parentId === undefined ? null : findRun(r, run.parentId);
  const by = above === null ? '' : `, for ${nameOf(above.bot)} (${above.id})`;
  return [`Asked by ${nameOf(run.bot)} (${run.id})${by}. The work began with ${run.rootId}.`];
}
/** Of what goes to a bot in the other space: from where to where. */
function crossingOf(target: JsonObject): string[] {
  const { fromSpace, space, bot } = target;
  if (target['crosses'] !== true || typeof fromSpace !== 'string' || typeof space !== 'string') return [];
  const named = (s: string): string => SPACE_NAMES[s] ?? nameOf(s);
  const to = typeof bot === 'string' ? ` to ${nameOf(bot)}` : '';
  return [`This goes from ${named(fromSpace)}${to} in ${named(space)}.`];
}

/** Of words for a bot that hold something it may not know yet (R-526). */
const tellingOf = ({ tells, bot }: JsonObject): string[] =>
  tells === true && typeof bot === 'string'
    ? [`This tells ${nameOf(bot)} something sensitive that it has not been told.`]
    : [];

/** What a run has read from outside, for every card that asks the owner for a yes. Empty when there is nothing. */
export function taintIn(
  r: Reader,
  labels: Pick<Labels, 'untrusted'>,
  sources: ReturnType<LabelStore['read']>['sources'],
): { taintSource?: string } {
  if (!labels.untrusted) return {};
  const source = broughtBy(sources);
  return {
    taintSource:
      source === undefined
        ? 'Something read earlier in this chat'
        : `${toolIn(r, source.tool)} (${nameOf(source.stepId)})`,
  };
}

function disclosureOf(r: Reader, a: Action): { disclosure?: string } {
  const asks = (id: string): boolean => a.decision.rules.some((r) => r.ruleId === id);
  if (asks('tight.typed') && a.facts.typed !== undefined)
    return {
      disclosure: `Use this site for this task: ${quoted(a.facts.typed.origin)}. The bot may then write to it without asking again.`,
    };
  if (!asks('tight.disclosure')) return {};
  const from =
    firstOf([...new Set(a.labels.privateSources.map((s) => serverIn(r, s) ?? quoted(s)))]) ||
    'something private';
  const names = a.facts.sink?.names ?? a.tool;
  const to = serverIn(r, a.tool) ?? (names === '' ? 'the receiver' : quoted(names));
  const server = toldServer(a);
  const always = server === null ? '' : ` "Always" means: let ${a.bot} send what it has read to ${to}.`;
  return {
    disclosure: `What was read from ${from} could go to ${to}.${always}`,
  };
}

/** Where an earlier copy went, for the card that warns of it. Undefined when its content was deleted. */
export function placeOf(target: string, facts: string | null): string | undefined {
  const t = JSON.parse(target) as JsonObject;
  if ('purged' in t) return undefined;
  const { recipients = [] } = JSON.parse(facts ?? '{}') as Partial<StoredFacts>;
  const people = recipientsOf(sendTargetOf(t), recipients).map((p) => visible(readable(p.handle)));
  if (people.length === 0) return undefined;
  return firstOf(people);
}

const firstOf = (all: readonly string[]): string =>
  `${all.slice(0, SHOWN).join(', ')}${all.length > SHOWN ? ` and ${all.length - SHOWN} more` : ''}`;
