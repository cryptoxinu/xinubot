import type { Json } from '@xinu/proto';
import { modelName, vendorName } from '../models/names.ts';
import { SEND_KEY, accessValue, botOfAccess, isAccessKey } from './access-items.ts';
import { REPLIES_PER_DAY, SECOND_LOOK, isLocalOnlyKey } from './host-view.ts';
import { MAC_KEYS, MAC_LICENCE, spaceOfMacKey } from './mac-items.ts';
import { mailSwitchIn, mailboxIn, mailboxOf } from './mail-items.ts';
import { NODE_KEYS, houseIn, mayLendIn, nodeIn } from './node-items.ts';
import { NOTES_KEYS } from './notes-items.ts';
import { outsideName } from './outside-name.ts';
import { SETUP_WORDS, TELEGRAM_KEYS } from './telegram-items.ts';
import { slackItemIn } from './slack-items.ts';
import { SHEET_KEYS, readersIn } from './sheet-items.ts';
import { wikiIn } from './wiki-items.ts';

const money = (micro: unknown): string =>
  typeof micro === 'number' ? `$${(micro / 1_000_000).toFixed(2)}` : 'an amount that cannot be read';
const named = (slug: string): string => slug.replaceAll(/[-_]/g, ' ');
const list = (v: Json): string =>
  Array.isArray(v)
    ? v
        .filter((x) => typeof x === 'string')
        .map(named)
        .join(', ')
    : '';

const and = (words: string[]): string =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;
const upper = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** What a bot may do or not, after "may". "your" takes the space with it: "in your personal calendar". */
const ACTS: Readonly<Record<string, string>> = {
  'browser.act': 'act on websites',
  'browser.download': 'download files',
  'calendar.*': 'read and change your calendar',
  'calendar.create': 'create events in your calendar',
  'calendar.update': 'change events in your calendar',
  'calendar.delete': 'delete events in your calendar',
  'calendar.respond': 'answer invitations',
  'doc.*': 'read and change documents',
  'doc.create': 'make documents',
  'doc.edit': 'change documents',
  'doc.pdf': 'make PDFs',
  'draft_message.send': 'send messages for you',
  'files_write.*': 'write files',
  'files_write.write': 'write files',
  'files_write.edit': 'change files',
  'files_write.move': 'move files',
  'files_write.trash': 'put files in the Trash',
  'mail.archive': 'archive your mail',
  'mail.trash': 'put your mail in the Trash',
  'feeds.*': 'open web addresses',
  'transcript.link': 'open web addresses',
  'transcript.file': 'read files',
  'mail.label': 'label your mail',
  'mail.leave_list': 'ask mailing lists to take you off',
  'reminders.create': 'create reminders',
  'reminders.update': 'change your reminders',
  'schedule.create': 'create automations',
  'schedule.update': 'change automations',
  'schedule.enable': 'switch on automations',
  'sheet.*': 'read and change tables',
  'sheet.create': 'make tables',
  'sheet.edit': 'change tables',
  'sheet.undo': 'take back changes to tables and documents',
  'shell.*': 'run commands on your Mac',
  'shell.run': 'run commands on your Mac',
  'sign_in.*': 'sign in to your accounts',
  'slack.react': 'react in Slack',
  'system.propose': 'put code to work that then runs by itself',
  'web_fetch.*': 'open web addresses',
  'web_fetch.fetch': 'open web addresses',
  'web_search.*': 'search the web',
  'web_search.search': 'search the web',
};
const actOf = (name: string): string | undefined => ACTS[name] ?? ACTS[`${name}.*`];

const EVERY = 'Every bot';
/** Each with what follows it: "Poppy may create events in your personal calendar". */
const SETTINGS: Readonly<Record<string, (who: string, act: string) => string>> = {
  allow: (who, act) => `${who} may ${act} without asking`,
  always_ask: (who, act) => `${who} needs your OK each time to ${act}`,
  block: (who, act) => (who === EVERY ? `No bot may ${act}` : `${who} may never ${act}`),
};
const LIMITS: Readonly<Record<string, string>> = {
  day: 'In a day, all together',
  month: 'In a month, all together',
  unattended_day: 'In a day, while you are not there',
};
const MODES: Readonly<Record<string, string>> = {
  read_only: 'only looks things up',
  ask: 'asks before it does something',
  run_everything: 'does things without asking',
};

function said(v: Json): string {
  if (v === true || v === 'allow') return 'yes';
  if (v === false || v === null || v === 'block') return 'no';
  return typeof v === 'string' || typeof v === 'number' ? named(String(v)) : 'set';
}

/** `mcp:<server>` or `mcp:<server>:<tool>`. The names are its maker's, so they stay as they are. */
function connector(key: string, value: Json): string {
  const [, server = '', tool] = key.split(':');
  const rule = (value ?? {}) as { enabled?: unknown; setting?: unknown };
  if (tool === undefined)
    return `Your bots may ${value === null || rule.enabled === false ? 'no longer ' : ''}use the connector ${server}`;
  const act = `use ${tool} of ${server}`;
  if (value === null || rule.setting === 'block') return `No bot may ${act}`;
  if (rule.setting === 'always_ask') return `Your bots need your OK each time to ${act}`;
  return `Your bots may ${act}${rule.setting === 'allow' ? ' without asking' : ', as your rules say'}`;
}

/** The choice "Full access" (R-163), and what belongs to it. */
const PEOPLE: Readonly<Record<string, string>> = {
  known: 'people you have written to',
  wrote_first: 'people who wrote to you first',
  new: 'new people',
  group: 'groups and lists',
  public: 'anything public',
  site: 'sites and services',
};
function access(key: string, value: Json): string {
  const kind = SEND_KEY.exec(key)?.[1];
  if (kind !== undefined)
    return `Messages to ${PEOPLE[kind] ?? named(kind)} ${value === 'send' ? 'go out without being shown to you' : 'are shown to you first'}`;
  const bot = botOfAccess(key);
  const who = bot === null ? EVERY : named(bot);
  if (value === null)
    return bot === null ? 'Nothing is chosen for every bot' : `${who} does as every bot does`;
  const said = accessValue(value);
  return typeof said === 'object' && said !== null ? `${who} has full access` : `${who} asks you first`;
}

function setting(key: string, value: Json, called?: string): string {
  if (isAccessKey(key) || SEND_KEY.test(key)) return access(key, value);
  if (key === REPLIES_PER_DAY)
    return `At most ${said(value)} messages a day go out without being shown to you`;
  if (key === 'undo_seconds') return `What is sent waits ${said(value)} seconds, so that you can undo it`;
  if (isLocalOnlyKey(key)) {
    const space = upper(named(key.slice(key.indexOf('.') + 1)));
    return value === true
      ? `Nothing from ${space} goes to a search outside this Mac`
      : `What stands in ${space} may go to a search outside this Mac`;
  }
  if (key === SECOND_LOOK)
    return value === true
      ? 'A second model looks at what goes to others before it goes'
      : 'What may go to others without asking goes without a second look';
  if (key === 'mac_approval_on_host')
    return value === 'allow' ? 'This Mac may approve too' : 'Only your other devices approve';
  if (key.startsWith('mcp:')) return connector(key, value);
  if (key === MAC_LICENCE) return "You confirm Apple's terms for a Mac of the bot's own";
  if (key.startsWith(MAC_KEYS)) {
    const space = upper(named(spaceOfMacKey(key) ?? key));
    return `The bot's own Mac for ${space} is switched ${value === true ? 'on' : 'off'}`;
  }
  const mail = mailSwitchIn(key);
  if (mail !== null) {
    const isOn = value === true;
    return mail.of === 'sends'
      ? `Mail ${isOn ? 'may go out from one of your accounts' : 'no longer goes out from one of your accounts'}`
      : `New mail in one of your accounts ${isOn ? 'may start work' : 'starts no work any more'}`;
  }
  if (mailboxIn(key) !== null)
    return value === null
      ? 'A mailbox is yours again, and not the address of a bot'
      : `One of your mailboxes is the own address of ${upper(named(mailboxOf(value)?.bot ?? ''))}`;
  if (key.startsWith(TELEGRAM_KEYS))
    return value === null
      ? 'Xinu Bot may no longer read the chats of your Telegram bot'
      : SETUP_WORDS.replace(/\.$/, '');
  if (key.startsWith(NOTES_KEYS))
    return value === null
      ? `Your bots may no longer read notes through ${called ?? 'this Notes connection'}`
      : "Your bots may read your notes in Apple's Notes";
  if (key.startsWith(NODE_KEYS)) {
    const mac = called ?? 'one of your other Macs';
    const lent = nodeIn(key)?.namespace;
    if (lent === 'desk')
      return mayLendIn(value)
        ? `Your bots may see and use ${mac} for work that you order`
        : `Your bots may no longer see or use ${mac}`;
    if (lent === 'shell')
      return mayLendIn(value)
        ? `Your bots may run commands on ${mac}, in a folder that you name`
        : `Your bots may no longer run commands on ${mac}`;
    const house = houseIn(value);
    return house === null
      ? `${mac} no longer helps with the things of a house`
      : `${mac} may use the things of the house "${outsideName(house.name)}"`;
  }
  const wiki = wikiIn(key);
  if (wiki !== null)
    return `The wiki of ${upper(wiki)} is ${value === null ? 'switched off' : 'kept from what you choose'}`;
  const slack = slackItemIn(key);
  if (slack?.of === 'starts_work')
    return `New messages in one of your Slack accounts ${value === true ? 'may start work' : 'start no work any more'}`;
  if (slack !== null)
    return value === 'none'
      ? 'A Slack conversation is closed to your bots'
      : value === 'write'
        ? 'Your bots may write in a Slack conversation'
        : 'Your bots only read in a Slack conversation';
  if (key.startsWith(SHEET_KEYS)) {
    const people = readersIn(value);
    return people === null
      ? 'A sheet that others can open is not followed any more'
      : `A tracker may follow a sheet that ${and(people)} can open too`;
  }
  if (key.startsWith('connection.')) return `A connection ${value === true ? 'stands still' : 'goes on'}`;
  if (key.startsWith('skill:')) return `Skill ${named(key.slice('skill:'.length))}: ${said(value)}`;
  const [bot = '', space = '', name = ''] = key.split('/');
  const who = bot === '*' ? EVERY : named(bot);
  const answer = typeof value === 'string' ? SETTINGS[value] : undefined;
  if (answer === undefined)
    return `${who}${space === '*' ? '' : ` in ${named(space)}`}, ${name}: ${said(value)}`;
  const act = actOf(name) ?? `use ${effectWords(name)}`;
  if (space === '*' || space === '') return answer(who, act);
  const mine = /\byour (?=calendar|mail|notes|reminders|accounts)/;
  return answer(
    who,
    mine.test(act) ? act.replace(mine, `your ${named(space)} `) : `${act} in ${upper(named(space))}`,
  );
}

function limit(key: string, value: Json): string {
  const amount = money((value as { ceilingMicro?: unknown } | null)?.ceilingMicro);
  const [kind = '', of = ''] = key.split(':');
  const what =
    LIMITS[key] ??
    { bot_day: `In a day, ${named(of)}`, automation: `In a day, ${named(of.split('/')[1] ?? of)}` }[kind] ??
    'For one piece of work';
  return `${what}: at most ${amount}`;
}

function permission(key: string, value: Json): string {
  const at = key.indexOf('.');
  const [bot, right] = [named(key.slice(0, at)), key.slice(at + 1)];
  if (right === 'mode')
    return `${bot} ${(typeof value === 'string' ? MODES[value] : undefined) ?? said(value)}`;
  if (right === 'spaces') return `${bot} works in ${list(value) || 'no space'}`;
  if (right === 'tools.allow') return `${bot} may use ${list(value) || 'no tool'}`;
  if (right === 'primary') return `${bot} is the bot you talk to first`;
  return `${bot}, ${named(right.replaceAll('.', ' '))}: ${said(value)}`;
}

function provider(key: string, value: Json, called?: string): string {
  const [space = '', slug = ''] = key.split('/');
  const { trains, models } = (value ?? {}) as { trains?: unknown; models?: unknown };
  const names = Array.isArray(models)
    ? (models as { model?: unknown }[]).flatMap((m) => (typeof m.model === 'string' ? [m.model] : []))
    : [];
  const which = names.length === 0 ? '' : `, with ${and([...new Set(names)].map(modelName))}`;
  const vendor = called ?? vendorName(slug);
  const privacy =
    trains === 'no'
      ? `You confirm that ${vendor} does not train on what you send.`
      : `Nothing private goes to ${vendor}.`;
  return `${vendor} may answer in ${upper(named(space))}${which}. ${privacy}`;
}

const KINDS: Readonly<Record<string, (key: string, value: Json, called?: string) => string>> = {
  ...{ limit, provider_entry: provider, bot_permission: permission, thing_setting: setting },
};

/**
 * A rule in a plain sentence, for a list that somebody reads. What the owner signs is the exact line beside it: this
 * sentence is never signed, and never the only thing that is shown at a signature. `called`: see `ChangeRule`.
 */
export function itemWords(kind: string, key: string, value: Json, called?: string): string {
  const words = KINDS[kind]?.(key, value, called) ?? (typeof value === 'string' ? value : named(key));
  return upper(words);
}

/** `shell.run`: "run commands on your Mac". One that nobody gave words is named as it is: `post.send` is "post, send". */
export function effectWords(name: string): string {
  const act = ACTS[name];
  if (act !== undefined) return act;
  const [tool = '', operation = ''] = name.split('.');
  return operation === '' || operation === '*' ? named(tool) : `${named(tool)}, ${named(operation)}`;
}
