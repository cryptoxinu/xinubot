import { canonicalJson } from '@xinu/proto/signing';
import type { idMaker } from '../ids.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { Registry } from '../registry.ts';
import { putBotItems } from '../policy/bot-items.ts';
import { closeBot } from '../policy/closed.ts';
import { type KeptSignature, itemLine, newBotLine } from '../policy/signed-items.ts';
import type { Tx } from '../store/index.ts';
import { readBot } from './bot-file.ts';
import { requireSeeded } from './edits.ts';
import { diffOf } from './git/lines.ts';
import { filesOf } from './folder-text.ts';
import { linesOfFiles } from './long-diff.ts';
import { requireOwnName, requireOwnSlug } from './like-names.ts';
import type { Actor, CommitInfo, HomeFile, HomeRepo } from './home-repo.ts';
import { type Rights, rightKey } from './rights.ts';
import { type Roster, recordOf } from './roster.ts';
import { type FromStarter, recordGiven } from './shipped.ts';

/** A bot that is not there yet: its folder, whose `BOT.yaml` says what it may do. */
export interface NewBot {
  slug: string;
  files: HomeFile[];
  /** Of one that was worked out with the owner: what they said of it, each on a line that code wrote (L27b). */
  talk?: string[];
}
/** What the owner gives a new bot. All else stands at its default, so that it asks (R-030). */
const GIVEN = ['spaces', 'allow'] as const satisfies (keyof Rights)[];
const itemsOf = (slug: string, rights: Rights) =>
  GIVEN.map((right) => ({ key: rightKey(slug, right), value: rights[right] ?? [] }));

/**
 * The whole bot as the owner reads and signs it. Its first lines are the rights, in the words of a change of the policy,
 * and every line that a file holds begins with a sign, so no file can write a line of ours.
 */
export const textOfNew = (bot: NewBot): string =>
  [headOfNew(bot), '\n', ...diffsOf(bot).map((d) => d.diff)].join('');
/** The same with one line for each file. */
export const shortOfNew = (bot: NewBot): string => `${headOfNew(bot)}\n${linesOfFiles(diffsOf(bot))}`;

const diffsOf = ({ files }: NewBot): { path: string; diff: string }[] =>
  [...files]
    .sort((a, b) => (a.path < b.path ? -1 : 1))
    .map((f) => ({ path: f.path, diff: diffOf(f.path, null, f.text) }));
const [TALK, SAYS] = ['What you said of it, and what is only assumed:', '· '];
function headOfNew({ slug, files, talk = [] }: NewBot): string {
  const { file, says } = readBot(files.find((f) => f.path === `bots/${slug}/BOT.yaml`)?.text ?? '');
  return [
    newBotLine(slug),
    `Its name: ${file.name}\n`,
    ...itemsOf(slug, says).map(
      ({ key, value }) => `${itemLine('bot_permission', key, undefined, value, value.length > 0)}\n`,
    ),
    ...(talk.length === 0 ? [] : [`\n${TALK}\n`, ...talk.map((line) => `${SAYS}${line}\n`)]),
  ].join('');
}
/** What `textOfNew` made. */
export function newFrom(text: string): NewBot {
  const [, slug] = /^A new bot: ([a-z0-9-]+)\n/.exec(text) ?? [];
  const files = filesOf(text);
  // No line of a file begins like one of these.
  const talk = text.split('\n').flatMap((l) => (l.startsWith(SAYS) ? [l.slice(SAYS.length)] : []));
  const bot = { ...{ slug: slug ?? '', files }, ...(talk.length === 0 ? {} : { talk }) };
  if (slug === undefined || textOfNew(bot) !== text)
    throw new XinuError('approval_mismatch', 'this is not a new bot as it was shown');
  return bot;
}

/** Told in the transaction that makes a bot. */
export interface BotCreated {
  slug: string;
  spaces: string[];
  /** Of a bot that a run asked for. */
  actionId?: string;
  /** Of a bot from a recipe. */
  recipeBlob?: string;
  /** Of a bot that ships with this program. */
  starter?: FromStarter;
}
const listeners = new Registry<string, (t: Tx, e: BotCreated) => void>('listener for new bots');
/** In `wire` (L27). A listener that throws takes the bot back. */
export function onBotCreated(fn: (t: Tx, e: BotCreated) => void): void {
  listeners.add(`${listeners.keys().length}`, fn);
}

export interface Makers {
  home: () => HomeRepo;
  roster: Roster;
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  /** The version of this program. */
  version: () => string;
}

/** Refuses a bot that cannot be made, before the owner is asked and again when it is. */
export function requireNew(t: Pick<Tx, 'prepare'>, o: Makers, { slug, files }: NewBot): void {
  requireSeeded(o.home(), t);
  // Also of one that was removed: its threads, and what it knew, are still kept under that name.
  if (o.home().lastChange(t, `bots/${slug}/BOT.yaml`) !== null)
    throw new XinuError('conflict', 'a bot has or had this short name', {
      reason: 'slug_in_use',
      bot: slug,
    });
  const { file, says } = readBot(files.find((f) => f.path === `bots/${slug}/BOT.yaml`)?.text ?? '');
  if (says.spaces.length === 0)
    throw new XinuError('invalid_argument', 'a bot works in at least one space', { field: 'spaces' });
  const rights = { ...says, primary: false, mode: 'ask' as const, pinned: [], peers: [] };
  if (canonicalJson({ ...rights }) !== canonicalJson({ ...says }) || file.archived)
    throw new XinuError('invalid_argument', 'a new bot begins in the mode ask and with nothing else', {
      field: 'mode',
    });
  requireOwnSlug(t, o.roster, slug);
  requireOwnName(t, o.roster, slug, file.name);
  o.roster.requireRoom(t, recordOf({ slug, file, rights, state: 'active', small: null }));
}

/** Makes the bot in one commit, with the rights that this signature gives. Nothing of it was there before. */
export function makeBot(
  t: Tx,
  o: Makers,
  m: {
    text: string;
    /** `diff`: what the owner signed, when that is a short form of the text. */
    signed: Omit<KeptSignature, 'diff'> & { diff?: string };
    deviceId: string;
    actor: Actor;
    origin: 'owner' | 'agent' | 'imported' | 'untrusted';
    proposalId?: string;
    told?: Pick<BotCreated, 'actionId' | 'recipeBlob' | 'starter'>;
  },
): CommitInfo & { slug: string } {
  const bot = newFrom(m.text);
  requireNew(t, o, bot);
  const { slug, files } = bot;
  const { says } = readBot(files.find((f) => f.path === `bots/${slug}/BOT.yaml`)?.text ?? '');
  // Of a bot that had this name before nothing is left to this one.
  closeBot(t, slug);
  putBotItems(t, itemsOf(slug, says), {
    ...{ newId: () => o.newId('prp'), at: o.clock.now(), deviceId: m.deviceId },
    signed: { diff: m.text, ...m.signed },
  });
  const info = o.home().commitIn(t, {
    ...{ verb: 'create', files, actor: m.actor, origin: m.origin },
    ...(m.proposalId === undefined ? {} : { proposalId: m.proposalId }),
  });
  const starter = m.told?.starter;
  if (starter !== undefined) recordGiven(t, { bot: slug, starter, files, made: info });
  for (const k of listeners.keys()) listeners.get(k)?.(t, { ...m.told, slug, spaces: says.spaces });
  return { ...info, slug };
}
