import type { Json, JsonObject } from '@xinu/proto';
import { staysOff } from '../access/words.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import { sendIfAllowed } from '../voices/ports.ts';
import {
  ASK_FIRST,
  type AccessValue,
  FULL_ACCESS,
  SEND_KEY,
  accessValue,
  botOfAccess,
  countingAccess,
  isAccessKey,
  isWideAccess,
  ownKey,
} from './access-items.ts';
import { isImported } from './correspondents.ts';
import { accessManifest } from './registries.ts';
import { modeOf } from './settings.ts';
import { type ItemInForce, findItem, itemsInForce } from './signed-items.ts';
import type { Access, RecipientKind } from './types.ts';

/** What counts for this bot now: its own choice, else that of every bot. Null: nobody ever chose. Read at every use (R-265). */
export function choiceOf(r: Reader, bot: string): AccessValue | null {
  const item = findItem(r, 'thing_setting', ownKey(bot)) ?? findItem(r, 'thing_setting', FULL_ACCESS);
  return item === null ? null : (countingAccess(item.key, item.value, item.trust) as AccessValue);
}
/** Whether the owner has signed full access for this bot, with a list that has this operation on what is their own. */
export function accessCovers(r: Reader, bot: string, tool: string, operation: string): boolean {
  const said = choiceOf(r, bot);
  if (said === null || said === ASK_FIRST) return false;
  return accessManifest()?.covers(said.manifest, tool, operation, 'own') === true;
}
/** What counts for a run and for each one above it, so that no bot works through another (R-536). */
export function choicesAbove(r: Reader, run: Pick<Run, 'bot' | 'parentId'>): (AccessValue | null)[] {
  const all = [choiceOf(r, run.bot)];
  for (let up = run.parentId; up !== undefined;) {
    const parent = findRun(r, up);
    if (parent === null) return [...all, ASK_FIRST];
    all.push(choiceOf(r, parent.bot));
    up = parent.parentId;
  }
  return all;
}
/** "Ask first" holds whatever the mode of the bot is, and so does a choice whose signature has ended. */
export const isHeldToAsk = (r: Reader, run: Pick<Run, 'bot' | 'parentId'>): boolean =>
  choicesAbove(r, run).includes(ASK_FIRST);

/** Whether a bot does things without a word: by its mode, and never against "Ask first". */
export const worksByMode = (r: Reader, run: Pick<Run, 'bot' | 'parentId'>): boolean =>
  modeOf(r, run.bot) === 'run_everything' && !isHeldToAsk(r, run);

/**
 * Whether the owner's signed choice covers this operation of ours for this run, and for each one above it. For what is no
 * effect outside and still waits for one tap of the owner, as asking a public service for the first time does (R-590).
 */
export const isCoveredByAccess = (
  r: Reader,
  run: Pick<Run, 'bot' | 'parentId'>,
  tool: string,
  operation: string,
): boolean =>
  choicesAbove(r, run).every(
    (said) =>
      said !== null &&
      said !== ASK_FIRST &&
      accessManifest()?.covers(said.manifest, tool, operation, 'own') === true,
  );

/** The bots with a choice of their own that is wide. One tap on "Ask first" for every bot takes these back too. */
export const botsWithOwn = (r: Reader): string[] =>
  itemsInForce(r, 'thing_setting').flatMap((i) => {
    const bot = isAccessKey(i.key) ? botOfAccess(i.key) : null;
    return bot !== null && isWideAccess(i.value) ? [bot] : [];
  });

/** What a choice comes to now. `other_version`: signed for a list that this build does not have, so it turns nothing on. */
export type AccessHolds = 'none' | 'ask_first' | 'full' | 'other_version';
function holdsNow(said: AccessValue | null): { holds: AccessHolds; news: boolean } {
  if (said === null || said === ASK_FIRST) return { holds: said ?? 'none', news: false };
  const manifest = accessManifest();
  if (manifest?.byDigest(said.manifest) === undefined) return { holds: 'other_version', news: false };
  return { holds: 'full', news: manifest.added(said.manifest).length > 0 };
}
/** Whether what full access turns on reaches anybody but the owner. As long as nothing does, no message goes out by it. */
function reachesOthers(): boolean {
  const rows = accessManifest()?.current().manifest.on ?? [];
  return rows.some((x) => x.kind === 'operation' && x.reach === 'others');
}

/** What the page "Full access" says, for every bot and for each one that is there. The app adds nothing to it. */
export function accessNow(r: Reader, bots: readonly string[]): JsonObject {
  const manifest = accessManifest()?.current();
  const every = findItem(r, 'thing_setting', FULL_ACCESS);
  return {
    manifest: manifest?.digest ?? null,
    reaches: reachesOthers(),
    every: holdsNow(
      every === null ? null : (countingAccess(every.key, every.value, every.trust) as AccessValue),
    ),
    bots: bots.map((bot) => ({
      ...{ bot, own: findItem(r, 'thing_setting', ownKey(bot)) !== null },
      ...holdsNow(choiceOf(r, bot)),
      // What was signed waits then, for the mode comes first (R-020, step 3).
      ...(modeOf(r, bot) === 'read_only' ? { onlyReads: true } : {}),
    })),
  };
}

export function sendChoice(r: Reader, kind: RecipientKind): 'show' | 'send' {
  const item = findItem(r, 'thing_setting', `send.${kind}`);
  return item !== null && countingAccess(item.key, item.value, item.trust) === 'send' ? 'send' : 'show';
}

/** Refuses a choice that nobody could mean: one of an older or a newer list than the owner is shown here. */
export function checkAccess(key: string, value: Json): void {
  if (SEND_KEY.test(key)) {
    if (value !== null && value !== 'show' && value !== 'send')
      throw new XinuError('invalid_argument', 'this is "show" or "send"');
    return;
  }
  if (value === null) return;
  const said = accessValue(value);
  if (said === null) throw new XinuError('invalid_argument', 'full access is on, or "Ask first"');
  if (said === ASK_FIRST) return;
  const manifest = accessManifest();
  if (manifest === undefined) throw new XinuError('unsupported', 'full access is not in this version yet');
  if (said.manifest !== manifest.current().digest)
    throw new XinuError('conflict', 'what full access turns on has changed since this was shown', {
      manifest: manifest.current().digest,
    });
}

/** The choices that were signed for an older list than the present one, with what is new since. */
export function olderChoices(r: Reader): { key: string; from: string }[] {
  const manifest = accessManifest();
  if (manifest === undefined) return [];
  return itemsInForce(r, 'thing_setting').flatMap((i: ItemInForce) => {
    if (!isAccessKey(i.key) || i.trust !== 'in_force') return [];
    const said = accessValue(i.value);
    if (said === null || said === ASK_FIRST || said.manifest === manifest.current().digest) return [];
    // A list that this build does not know is that of a newer one: there is nothing to add to it here.
    const isOlder =
      manifest.byDigest(said.manifest) !== undefined && manifest.added(said.manifest).length > 0;
    return isOlder ? [{ key: i.key, from: said.manifest }] : [];
  });
}

/** Accepted risks 23, 25 and 26 in words (04-security.md, section 6). */
const FOOLED = 'Accepted risk 23: text from outside can fool a bot into changing your own things';
const TAKEN_BACK =
  'The list "Done for you" shows what was done, and Undo brings your files back for at least 7 days';
const RISKS = (sends: boolean): string[] => [
  sends
    ? `${FOOLED}, or into a message to people you set to "send". After such text a message asks you first, unless a permission that you signed covers text from outside, so what remains is what gets past that check. ${TAKEN_BACK}, but cannot call back a message.`
    : `${FOOLED}. ${TAKEN_BACK}. Once you sign for a version that can send, it could also be a message to people you set to "send".`,
  'Accepted risk 25: programs that a bot writes and runs itself run on this Mac in a closed workspace without you reading them. A script, a Makefile or a package.json that it writes into your folders runs outside of that, with all your rights, once you or a program of yours starts it.',
  'Accepted risk 26: a message can steer the answer that its own sender gets. For money and promises code looks for a list of words, so "no amount or commitment was detected" does not mean that there is none.',
];
const PEOPLE: Record<RecipientKind, string> = {
  known: 'People you have written to',
  wrote_first: 'People who wrote to you first',
  new: 'New people',
  group: 'Groups and lists',
  public: 'Anything public',
  site: 'Sites and services',
};

/** The apps know the line by this beginning and show it as it is. */
const NOT_BY_ACCESS = 'In this version full access lets no bot send by itself';
const STAYS_SO = 'What you set to ask each time, or turned off, stays so.';
/**
 * What "send" comes to beside its own line, and full access itself, whatever was chosen for messages before. There are three
 * cases, and no sentence may mix them: by full access no message goes; by a signed permission each goes that it covers; and
 * a bot whose mode is to work without asking sends with no permission (`startOf` in steps.ts). The last two need the part
 * that sends without a tap (rule 31 of L13b), so what is said hangs on whether this build has it.
 */
export const noneSends = (): string =>
  sendIfAllowed() === null
    ? `${NOT_BY_ACCESS}: each message that a bot writes waits for your Send. A bot can still act outside unasked, for example at home or through a tool of an outside service, which can send something too. That takes a permission that you signed for it, or a bot whose own mode is to work without asking: then only in work that you began, while you are there, and until it has read something from outside. ${STAYS_SO}`
    : `${NOT_BY_ACCESS}. Two other things do. A permission that you signed lets each message go that it covers, without your Send. And a bot whose own mode is to work without asking needs no permission: it sends to people you have written to, and does other things outside, for example at home or through a tool of an outside service, which can send something too. It does so only in work that you began, while you are there, and until it has read something from outside. Every other message that a bot writes waits for your Send, and so does each draft that Xinu Bot is unsure of. ${STAYS_SO}`;
const POSTS_ASK = 'A post on X is not among this: you see each one first.';
const COUNTS_LATER = 'This choice counts once you have signed for a version that can send.';
const SENDS =
  'This counts for bots with full access. After a bot has read a web page, a mail or a file, its message still asks you first, unless a permission that you signed covers text from outside.';

/** To look something up is to tell somebody what is looked for. */
export const LOOKS_OUTSIDE =
  'What it looks up still goes to where it looks, such as a search, a website or a tool of an outside service.';
export const ONLY_READS = `Whatever you sign here, such a bot changes nothing and writes to nobody until you give it another mode. ${LOOKS_OUTSIDE}`;
/** Of a bot that only looks things up full access changes nothing until its mode does. The apps know it by its beginning. */
const waitsForMode = (bots: readonly string[]): string =>
  `Only looking things up is the mode of ${bots.join(', ')}. ${ONLY_READS}`;
/** This bot, or every one, where its own mode is to only look things up. */
function onlyReading(r: Reader, bot: string | null): string[] {
  const all =
    bot === null
      ? itemsInForce(r, 'bot_permission').flatMap(({ key }) => /^([a-z0-9-]+)\.mode$/.exec(key)?.[1] ?? [])
      : [bot];
  return all.filter((b) => modeOf(r, b) === 'read_only');
}

/** One item of a change. */
export interface Changed {
  key: string;
  value: Json;
}
/**
 * The words of the sheet for one item, after the line that says exactly what is signed. Fixed in the build. `all`: the
 * whole change, so that what holds for full access and for a choice to send stands there once.
 */
export function accessText(
  r: Reader,
  key: string,
  value: Json,
  all: readonly Changed[] = [{ key, value }],
): string[] {
  const kind = SEND_KEY.exec(key)?.[1] as RecipientKind | undefined;
  if (kind !== undefined)
    return value === 'send'
      ? [
          `${PEOPLE[kind]}: send without showing you first.`,
          ...(kind === 'public' ? [POSTS_ASK] : []),
          ...(reachesOthers() ? [SENDS] : [...(isSaidOf(all) ? [] : [noneSends()]), COUNTS_LATER]),
        ]
      : [`${PEOPLE[kind]}: show me first.`];
  const bot = botOfAccess(key);
  const who = bot === null ? 'every bot' : `the bot ${bot}`;
  const said = accessValue(value);
  const manifest = accessManifest();
  if (said === null) return [`${bot === null ? 'No choice' : 'No choice of its own'} for ${who}.`];
  if (said === ASK_FIRST || manifest === undefined) return [`Ask first, for ${who}.`];
  const reading = onlyReading(r, bot);
  const beside = [
    ...(reading.length === 0 ? [] : [waitsForMode(reading)]),
    ...(reachesOthers() ? [] : [noneSends()]),
  ];
  const before = findItem(r, 'thing_setting', key);
  const had = before === null ? null : (countingAccess(key, before.value, before.trust) as AccessValue);
  const from = had === null || had === ASK_FIRST ? undefined : manifest.byDigest(had.manifest);
  if (had !== null && had !== ASK_FIRST && from !== undefined) {
    const rows = manifest.added(had.manifest);
    return [
      `Full access for ${who}, with what is new in this version:`,
      ...list(manifest.sheet(rows).on),
      ...beside,
    ];
  }
  const { on, off } = manifest.sheet();
  return [
    bot !== null && reading.length > 0
      ? `Full access for ${who}. Once it has another mode it works without asking about your own things, also when you are away.`
      : `Full access for ${who}. It works without asking about your own things, also when you are away.`,
    ...beside,
    ...under('What this turns on:', on),
    ...under(
      'What still asks you first:',
      off.filter((l) => !staysOff(l)),
    ),
    ...under('What stays off:', off.filter(staysOff)),
    ...RISKS(reachesOthers()),
    'You can take this back at any time with one tap.',
  ];
}
/** Full access is turned on in the same change, and its own words say it. "Ask first" beside this says nothing of it. */
const isSaidOf = (all: readonly Changed[]): boolean =>
  all.some((i) => isAccessKey(i.key) && isWideAccess(i.value));
const list = (lines: readonly string[]): string[] => lines.map((l) => `• ${l}`);
const under = (heading: string, lines: readonly string[]): string[] =>
  lines.length === 0 ? [] : [heading, ...list(lines)];

export class StoredAccess implements Access {
  readonly #store: () => Store;

  constructor(store: () => Store) {
    this.#store = store;
  }
  on(bot: string): boolean {
    return this.#store().readTx((r) => {
      const said = choiceOf(r, bot);
      return said !== null && said !== ASK_FIRST;
    });
  }
  choice(kind: RecipientKind): 'show' | 'send' {
    return this.#store().readTx((r) => sendChoice(r, kind));
  }
  joined(account: string): boolean {
    return this.#store().readTx((r) => isImported(r, account));
  }
}
