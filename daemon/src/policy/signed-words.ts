import type { Json, JsonObject } from '@xinu/proto';
import { SEND_KEY, isAccessKey } from './access-items.ts';
import { type Changed, LOOKS_OUTSIDE, accessText } from './access.ts';
import { findRow, signInOf } from '../connections/rows.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { MAC_KEPT_PLACES, MAC_LICENCE, spaceOfMacKey, spaceOfReadyKey } from './mac-items.ts';
import { type MailSwitch, mailSwitchIn, mailboxIn, mailboxOf } from './mail-items.ts';
import { replacedBy } from './own-mailboxes.ts';
import { type SlackItem, slackItemIn } from './slack-items.ts';
import { calledIn, nameOfBot } from './registries.ts';
import { DEFAULT_REPLIES, DEFAULT_UNDO_SECONDS, HOST_APPROVAL, REPLIES_PER_DAY } from './signed-items.ts';
import { SHEET_KEYS, readersIn } from './sheet-items.ts';
import { SECOND_LOOK, isLocalOnlyKey, mcpServer } from './settings.ts';
import { LENDING_WORDS, houseIn, houseWords, isLending, mayLendIn, nodeIn } from './node-items.ts';
import { notesIn, notesKey, notesWords, scopeIn } from './notes-items.ts';
import { MAC_FOLDERS, folderWords } from './mac-folders.ts';
import { SETUP_WORDS, setupIn } from './telegram-items.ts';
import { sendIfAllowed } from '../voices/ports.ts';
import { insideQuotes, outsideName } from './outside-name.ts';
import { wikiIn, wikiWords } from './wiki-items.ts';

/** Accepted risk 20 in words. The sheet shows them before the owner signs. */
const HOST_RISK =
  'Accepted risk 20: a program that runs as you on the Mac with Xinu Host could cover or forge what is shown while ' +
  'you touch the sensor, so that your touch approves something else.';

const TOOL = /^(\*|[\w-]+)\/(\*|[\w-]+)\/(.+)$/;
const RIGHT = /^([\w-]+)\.(.+)$/;
const SKILL = /^skill:(?:bot\/([^:]+)|([^:]+)):(.+)$/;
const ENTRY = /^([^/]+)\/(.+)$/;
const PAUSED = /^connection\.(acc_[0-9A-Z]{26})\.paused$/;
const OF_BROWSER = /^browser\.(account|site|control_site)\.(.+)$/;

const capital = (s: string): string => s.slice(0, 1).toUpperCase() + s.slice(1);
/** The names that stand in a value, each marked, on one line. */
const listed = (v: Json | undefined): string =>
  Array.isArray(v) && v.length > 0 ? v.map((x) => quote(typeof x === 'string' ? x : '?')).join(', ') : '';
const quote = (s: string): string => `"${insideQuotes(s)}"`;
const fields = (v: Json): JsonObject => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {});

/**
 * What an item does when the owner signs it, in sentences of code (R-535). The line letter by letter stands beside them and
 * is never the only thing that says it, so an item without a sentence is refused.
 */
export function wordsOfItem(
  r: Reader,
  kind: string,
  key: string,
  value: Json,
  all: readonly Changed[] = [{ key, value }],
): string[] {
  const words =
    kind === 'thing_setting'
      ? ofThing(r, key, value, all)
      : kind === 'bot_permission'
        ? ofBot(key, value)
        : kind === 'provider_entry'
          ? ofEntry(key, value, calledIn(r, kind, key))
          : null;
  if (words === null) throw new XinuError('unsupported', 'nobody has put this item into words');
  return words;
}

function ofThing(r: Reader, key: string, value: Json, all: readonly Changed[]): string[] | null {
  if (isAccessKey(key) || SEND_KEY.test(key)) return accessText(r, key, value, all);
  if (key === HOST_APPROVAL)
    return value === 'allow'
      ? ['Touch ID on the Mac that runs Xinu Host can approve too.', HOST_RISK]
      : ['Touch ID on the Mac that runs Xinu Host approves nothing any more.'];
  if (key === 'undo_seconds') {
    if (value === 0) return ['What is sent goes at once, with no time for Undo.'];
    return [`What is sent waits ${Number(value ?? DEFAULT_UNDO_SECONDS)} seconds, so that you can undo it.`];
  }
  if (key === REPLIES_PER_DAY) {
    const most = Number(value ?? DEFAULT_REPLIES);
    if (most === 0) return ['No message goes out by your rules alone. You see every one first.'];
    return [
      `By your rules alone, at most ${most} ${most === 1 ? 'message goes' : 'messages go'} out in a day without being shown to you, from all bots together.`,
    ];
  }
  if (isLocalOnlyKey(key)) {
    const space = capital(key.slice(key.indexOf('.') + 1));
    return value === true
      ? [`Nothing from ${space} goes to a search or a page reader outside this Mac.`]
      : [`What stands in ${space} may go to a search and a page reader outside this Mac.`];
  }
  if (key === SECOND_LOOK)
    return value === true
      ? [
          'Before something goes to others without a question, a second model looks at it. Where it objects, or does not answer, you are asked. It allows nothing.',
        ]
      : ['What may go to others without a question goes without the look of a second model.'];
  if (key === MAC_LICENCE) {
    const { text } = fields(value);
    return [
      `You confirm this sentence of Apple's terms for macOS: ${quote(typeof text === 'string' ? text : '?')}.`,
    ];
  }
  if (key === MAC_KEPT_PLACES) {
    const names = Array.isArray(value) ? value.map(String) : [];
    return [
      names.length === 0
        ? "You name no more places that the bot's own Mac never opens. Banks and mail services stay closed to it."
        : `The bot's own Mac never opens ${names.map(quote).join(', ')}. The everyday browser opens them instead.`,
    ];
  }
  const readySpace = spaceOfReadyKey(key);
  if (readySpace !== null) {
    const name = `The bot's own Mac for ${capital(readySpace)}`;
    const { memoryMb, quietHour } = fields(value);
    if (typeof memoryMb !== 'number' || typeof quietHour !== 'number')
      return [
        `${name} is no longer kept ready. It starts when it is needed, if this Mac has room for it then.`,
      ];
    const gb = memoryMb / 1024;
    return [
      `${name} is always ready with ${gb} GB. It holds ${gb + 0.5} GB of this Mac's memory all the time, also while it rests.`,
      `At ${quietHour} o'clock it is awake for a while, for the housekeeping of macOS, and once a week it starts anew.`,
    ];
  }
  const macSpace = spaceOfMacKey(key);
  if (macSpace !== null) {
    const name = `The bot's own Mac for ${capital(macSpace)}`;
    return value === true
      ? [
          `${name} is switched on. It starts when a task or you need it, and takes memory of this Mac while it runs.`,
        ]
      : [`${name} is switched off. One that runs is shut down, and what is on it stays.`];
  }
  const mail = mailSwitchIn(key);
  if (mail !== null) return ofMail(r, mail, value);
  const mailbox = mailboxIn(key);
  if (mailbox !== null) return ofMailbox(r, mailbox, value);
  const telegram = setupIn(key);
  if (telegram !== null) return ofTelegram(r, telegram, value);
  if (key.startsWith(MAC_FOLDERS)) return folderWords(r, key, value);
  const notes = notesIn(key);
  if (notes !== null) return ofNotes(r, notes, value);
  const node = nodeIn(key);
  if (node !== null) return ofNode(r, node, value);
  const slack = slackItemIn(key);
  if (slack !== null) return ofSlack(r, slack, value);
  const wiki = wikiIn(key);
  if (wiki !== null) return wikiWords(capital(wiki), value);
  if (key.startsWith(SHEET_KEYS)) {
    if (value === null) return ['A tracker follows this sheet only while nobody else can open it.'];
    // Its own lane says which sheet, and which tracker.
    const people = readersIn(value);
    return people === null
      ? null
      : [
          `A tracker may follow a sheet that these people can open too: ${listed(people)}.`,
          'It ends by itself when anybody else can open the sheet. That is asked each time the sheet has changed, and a change is looked for every five minutes.',
          'Somebody who is let in and out again in between is noticed only at Google, and only where its list of versions names them as a writer.',
        ];
  }
  // What one is that comes or stays, only its own lane can say.
  if (mcpServer(key) !== null)
    return value === null ? [`Nothing that was signed of ${quote(key)} counts any more.`] : null;
  const account = PAUSED.exec(key)?.[1];
  if (account !== undefined) return value === false ? ofResumed(r, account) : null;
  const [, part, of] = OF_BROWSER.exec(key) ?? [];
  if (part !== undefined && of !== undefined) return ofBrowser(r, part, of, value);
  const [, bot, shared, skill] = SKILL.exec(key) ?? [];
  if (skill !== undefined) return ofSkill({ skill, bot, source: shared ?? '' }, value);
  const [, who, space, tool] = TOOL.exec(key) ?? [];
  return who === undefined || space === undefined || tool === undefined
    ? null
    : [ofTool(who, space, tool, value)];
}

function mailboxName(r: Reader, row: NonNullable<ReturnType<typeof findRow>>): string {
  const { address, readUnder } = row.config;
  // Two accounts of one service look alike, and what is signed is meant for this address. One that was read under an
  // earlier sign-in may be that of somebody else, and is not named.
  const isOfNow = typeof address === 'string' && address !== '' && readUnder === signInOf(r, row);
  const at = isOfNow && address !== row.label ? ` (${address})` : '';
  return `${quote(row.label)}${at} in ${capital(row.space)}`;
}

/** Whether new messages of a workspace start work, and what bots may do in one of its conversations. */
function ofSlack(r: Reader, item: SlackItem, value: Json): string[] | null {
  const row = findRow(r, item.account);
  if (row === null)
    return value === null ? ['What was signed for a Slack account that is gone counts no more.'] : null;
  const name = `${quote(row.label)} in ${capital(row.space)}`;
  if (item.of === 'starts_work')
    return value === true
      ? [
          `New messages in the Slack account ${name} may start the work of your automations.`,
          'Whoever can write to you there can bring that about.',
        ]
      : [`New messages in the Slack account ${name} start no work any more. Reading and the digest go on.`];
  // By its id: a name in Slack is one that others can change.
  const place = `the conversation ${item.conversation} of the Slack account ${name}`;
  if (value === 'none') return [`Your bots neither read nor write in ${place}.`];
  if (value === 'write')
    return [
      `Your bots may draft and react in ${place}, and post there after your approval.`,
      'A rule of yours can let a post go without asking you.',
    ];
  return value === null ? [`Your bots only read in ${place}.`] : null;
}

/** Whether a mailbox is the own address of a bot. */
function ofMailbox(r: Reader, account: string, value: Json): string[] | null {
  const row = findRow(r, account);
  if (row === null)
    return value === null ? ['What was signed for a mail account that is gone counts no more.'] : null;
  const name = mailboxName(r, row);
  if (value === null)
    return [`The mailbox ${name} is yours again. What you send to it starts no work of a bot by itself.`];
  const own = mailboxOf(value);
  if (own === null) return null;
  const old = findRow(r, replacedBy(r, account, row.space, own) ?? '');
  return [
    `The mailbox ${name} is the own address of the bot ${quote(nameOfBot(r, own.bot) ?? own.bot)}.`,
    ...(own.from.length === 0
      ? ['No mail in it starts anything before you name an address from which only you write.']
      : [
          `Nobody but you writes from: ${listed(own.from)}. The bot reads a mail from there and tells you what it could do with it.`,
          ...(old === null
            ? []
            : [
                `It takes the place of the mailbox ${mailboxName(r, old)}: work of the bot that starts with your mail there starts with your mail here from now on, and no longer there.`,
              ]),
          'No mail is an order. The bot does nothing with one before you say so in the chat, and mail from anywhere else starts nothing.',
        ]),
    'Nothing in it counts as yours: the morning mail, the wiki and how you write leave it out.',
  ];
}

/** Whether mail leaves from an account, and whether new mail in it starts work. */
function ofMail(
  r: Reader,
  { account, of }: { account: string; of: MailSwitch },
  value: Json,
): string[] | null {
  const row = findRow(r, account);
  if (row === null)
    return value === null ? ['What was signed for a mail account that is gone counts no more.'] : null;
  const name = mailboxName(r, row);
  if (of === 'sends')
    return value === true
      ? [
          `Mail may go out from the account ${name}.`,
          'You are asked before each mail goes, unless a rule of yours lets it go without that.',
        ]
      : [
          `No mail goes out from the account ${name} any more, also none that you have said yes to already.`,
          'Reading and drafting go on.',
        ];
  return value === true
    ? [
        `New mail in the account ${name} may start the work of your automations.`,
        'Whoever writes to you can bring that about.',
      ]
    : [`New mail in the account ${name} starts no work any more. Reading it and the morning card go on.`];
}

/** What the bot of a Telegram connection reads and does, for the one connection that is named. */
function ofTelegram(r: Reader, account: string, value: Json): string[] | null {
  const row = findRow(r, account);
  if (row === null)
    return value === null ? ['What was signed for a Telegram bot that is gone counts no more.'] : null;
  const name = `${quote(row.label)} in ${capital(row.space)}`;
  return value === null
    ? [`Nothing more is read from the Telegram connection ${name}, and nothing goes out from it.`]
    : [SETUP_WORDS, `This is for the Telegram connection ${name}.`];
}

/** Which notes the bots of a space may read, and on which Mac. */
function ofNotes(r: Reader, account: string, value: Json): string[] | null {
  const row = findRow(r, account);
  if (row === null)
    return value === null
      ? ['What was signed for notes that are not connected any more counts no more.']
      : null;
  if (value === null) {
    const name = calledIn(r, 'thing_setting', notesKey(account));
    const connection = name ?? `the Notes connection ${quote(row.label)} in ${capital(row.space)}`;
    return [`Your bots may no longer read notes through ${connection}.`];
  }
  const scope = scopeIn(value);
  return scope === null ? null : [...notesWords(scope, quote), `This is for ${capital(row.space)}.`];
}

/** What a further Mac of the owner may help with. Of what no lane offers yet nobody has the words, so it cannot be signed. */
function ofNode(r: Reader, { device, namespace }: NonNullable<ReturnType<typeof nodeIn>>, value: Json) {
  const row = r.prepare('SELECT name FROM devices WHERE id = ?').get([device]);
  if (row === undefined) return null;
  const mac = quote(String(row['name']));
  if (value === null) return [`The Mac ${mac} may no longer help with ${WHAT[namespace]}.`];
  if (isLending(namespace)) return mayLendIn(value) ? LENDING_WORDS[namespace](mac) : null;
  const house = namespace === 'house' ? houseIn(value) : null;
  return house === null ? null : houseWords(mac, quote(house.name));
}
const WHAT = {
  ...{ house: 'the things of a house', files: 'files' },
  ...{ desk: 'its programs and its screen', shell: 'commands' },
} as const;

/** The end of a pause. A pause itself needs no signature, so nothing else about it is put into words. */
function ofResumed(r: Reader, id: string): string[] | null {
  const row = r.prepare('SELECT label, space FROM accounts WHERE id = ?').get([id]);
  if (row === undefined) return null;
  const name = `The account ${quote(String(row['label']))} in ${capital(String(row['space']))}`;
  return [`${name} is no longer paused. Your bots may use it again, and what waited for it goes on.`];
}

/** What the owner sets for the browser. Its own module has checked the value before. */
function ofBrowser(r: Reader, part: string, of: string, value: Json): string[] | null {
  if (part === 'account') return ofLogin(r, of, value);
  const site = quote(of);
  if (part === 'control_site')
    return value === true
      ? [`No bot may open ${site}, nor anything below that name.`]
      : [`${site} is no longer closed to your bots by your own word.`];
  if (value === null) return [`What you had set for the site ${site} no longer counts.`];
  const { alwaysAsk, allow, ads } = fields(value);
  const free = listed(allow);
  const lines = [
    ...(alwaysAsk === true ? [`Bots ask each time before they press something on ${site}.`] : []),
    ...(alwaysAsk !== true && free !== ''
      ? [`On ${site} bots press these without asking you: ${free}.`]
      : []),
    ...(ads === true ? [`While ${site} is open, the browser loads ads and trackers too.`] : []),
  ];
  return lines.length > 0 ? lines : [`Nothing of your own is set for the site ${site}.`];
}

/** Who may use the owner's login at a site. A list counts in every run, also in one that nobody began by hand. */
function ofLogin(r: Reader, id: string, value: Json): string[] | null {
  const row = r.prepare('SELECT label FROM accounts WHERE id = ?').get([id]);
  if (row === undefined) return null;
  const login = `your login at ${quote(String(row['label']))}`;
  if (value === null)
    return [`Only a bot to which you named the site may use ${login}, and only in what you begin yourself.`];
  const bots = listed(value);
  return bots === ''
    ? [`No bot may use ${login}.`]
    : [`These bots may use ${login}, also in runs that begin by themselves: ${bots}.`];
}

function ofTool(who: string, space: string, tool: string, value: Json): string {
  const where = space === '*' ? '' : ` in ${capital(space)}`;
  const name = `${who === '*' ? 'Every bot' : `The bot ${who}`}${where}`;
  if (value === 'block') return `${name} may never use ${tool}.`;
  if (value === 'always_ask') return `${name} asks each time before it uses ${tool}.`;
  if (value === 'allow')
    return `${name} may use ${tool}. It is not blocked, and asks only when something else says so.`;
  return `${name} has no setting for ${tool} any more, so a wider one or none counts.`;
}

function ofSkill(
  { skill, bot, source }: { skill: string; bot: string | undefined; source: string },
  value: Json,
): string[] {
  const from = bot !== undefined ? ` of the bot ${bot}` : source === 'shared' ? '' : ` from ${source}`;
  const name = `The skill "${outsideName(skill)}"${from}`;
  if (value === null) return [`${name} has no setting any more.`];
  const { enabled, bots, scripts, vouched, localSummary } = fields(value);
  if (enabled !== true) return [`${name} is off.`];
  const named = listed(bots);
  const count = Object.keys(fields(scripts ?? null)).length;
  return [
    `${name} is on, for ${named === '' ? 'every bot that has it' : `these bots: ${named}`}, as it is now.`,
    ...(count === 0 ? [] : [`Bots may copy and run ${count === 1 ? 'its script' : `its ${count} scripts`}.`]),
    ...(vouched === undefined ? [] : ['Its text counts as your own words.']),
    ...(typeof localSummary === 'string' ? [`Bots read this about it: ${quote(localSummary)}.`] : []),
  ];
}

/** What a right of one bot says. Null for a right that nobody has put into words. */
export function ofBot(key: string, value: Json): string[] | null {
  const [, bot = '', right = ''] = RIGHT.exec(key) ?? [];
  const name = `The bot ${bot}`;
  const names = listed(value);
  switch (right) {
    case 'mode':
      if (value === 'run_everything')
        return [
          `${name} works without asking first in work that you began, while you are there; once it has read something from outside it asks before what you did not order. ${sendIfAllowed() === null ? '' : 'It then sends messages to people you have written to without your Send. '}It can then use tools of outside services too, which can send something. What always needs your signature, and what you set to ask each time, still asks.`,
        ];
      if (value === 'read_only')
        return [`${name} only looks things up. It changes nothing and writes to nobody. ${LOOKS_OUTSIDE}`];
      return [`${name} asks first, before anything has an effect outside.`];
    case 'spaces':
      if (value === null) return [`${name} goes back to the spaces that it began with.`];
      return [names === '' ? `${name} works in no space.` : `${name} works in: ${names}.`];
    case 'primary':
      return [value === true ? `${name} becomes your main bot.` : `${name} is not your main bot by name.`];
    case 'tools.allow':
      if (value === null) return [`${name} goes back to the tools that it began with.`];
      return [
        names === ''
          ? `${name} may use no tool that has an effect outside.`
          : `Of the tools that have an effect outside, the bot ${bot} may use: ${names}.`,
      ];
    case 'tools.pinned':
      return [names === '' ? `${name} has no tool always at hand.` : `${name} always has at hand: ${names}.`];
    case 'peers_readable':
      return [
        names === ''
          ? `${name} may read the notes of no other bot.`
          : `${name} may read the notes of these bots: ${names}.`,
      ];
    default:
      return null;
  }
}

function ofEntry(key: string, value: Json, called?: string): string[] | null {
  const [, space, slug] = ENTRY.exec(key) ?? [];
  if (space === undefined || slug === undefined) return null;
  const name = called ?? slug;
  const where = `Bots in ${capital(space)}`;
  if (value === null) return [`${where} may no longer use ${name}.`];
  const { kind, local, trains, dataClasses, models, profiles } = fields(value);
  if (kind === 'search') return [`${where} may send what they look for to ${name}.`];
  if (kind === 'reader') return [`${where} may have pages read by ${name}.`];
  if (kind !== 'model') return [`${where} may use ${name} as it is written below.`];
  const may = Array.isArray(models)
    ? models.map((m) => (typeof m === 'string' ? m : (fields(m)['model'] ?? null)))
    : [];
  const said = Object.entries(fields(profiles ?? null));
  const signIns = said.flatMap(([id, on]) => (on === true ? [id] : []));
  const others =
    said.length > 0 && signIns.length === 0 ? ' Not through the sign-ins that are turned off.' : '';
  return [
    local === true
      ? `${where} may use ${name}, which runs on your own Mac.`
      : `${where} may send what they work on to ${name}.${others}`,
    ...(listed(dataClasses) === '' ? [] : [`It may get data of these kinds: ${listed(dataClasses)}.`]),
    ...(listed(may) === '' ? [] : [`Its models: ${listed(may)}.`]),
    ...(signIns.length === 0 ? [] : [`With these sign-ins: ${listed(signIns)}.`]),
    ...(trains === 'no'
      ? [`You confirm that ${name} does not learn from what it gets.`]
      : local === true
        ? []
        : ['Nobody has said that it does not learn from what it gets.']),
  ];
}
