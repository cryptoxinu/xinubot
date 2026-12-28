import type { LossItem } from '@xinu/proto';
import { STEP } from '../backup/loss-list.ts';
import { putNotice } from '../engine/health.ts';
import type { FirstMessage, HandlerAnswer } from '../runtime/turn-handlers.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { paperIs } from './asks.ts';
import { PAPER, hadKey, openers, ownerKeyOf, wrapFor } from './setup.ts';
import { insideQuotes } from '../policy/outside-name.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** The notice whose "Open" leads to the page where the owner removes a device and gives the vault a new key. */
export const LOST = 'vault_lost_device';

type Kind = 'phone' | 'mac';
/** `lost`: a device is gone. `asks`: what somebody could open with it. */
interface Said {
  what: 'lost' | 'asks';
  /** Null: "a device". */
  kind: Kind | null;
}

const DEVICE = String.raw`(?:my|our) (?:(?:old|other|lost|stolen|work|new) )?(phone|iphone|mobile|mac|macbook|laptop|computer|device)`;
const THEN = String.raw`(?:[.,;!]? ?(?:what (?:now|(?:do|should|can|must) i do(?: now)?)|help(?: me)?|please help))?`;
const LOST_WAYS = [
  String.raw`(?:i(?:'ve| have)?(?: just)? (?:lost|misplaced)|i (?:left|forgot)|somebody stole|someone stole|they stole) ${DEVICE}(?: (?:somewhere|on the (?:train|bus|plane)|in a (?:taxi|cab)|today|yesterday))?`,
  String.raw`${DEVICE} (?:is|was|got|has been|went) (?:lost|stolen|missing|gone)`,
  String.raw`i (?:can't|cannot|can not) find ${DEVICE}(?: any ?more| anywhere)?`,
];
const ASKS = String.raw`what (?:can|could) (?:somebody|someone|anybody|anyone|a thief|they|people|whoever (?:has|finds) it) (?:open|see|read|do|get)(?: at| to| into)? (?:with|on|from) ${DEVICE}`;
const LOST_FORM = new RegExp(`^(?:${LOST_WAYS.map((w) => `(?:${w})`).join('|')})${THEN}$`);
const ASKS_FORM = new RegExp(`^${ASKS}$`);

/** Only a whole message of these forms. With anything more in it, it goes to the bot like any other. */
export function read(message: string): Said | null {
  if (message.length > 200) return null;
  const words = message
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/\s+/g, ' ')
    .replace(/[.!?\s]+$/, '')
    .replace(/[.!?] /g, '. ')
    .replace(/^(?:help|oh no|hey|hi|please),? /, '')
    .trim();
  for (const [what, form] of [
    ['asks', ASKS_FORM],
    ['lost', LOST_FORM],
  ] as const) {
    const found = form
      .exec(words)
      ?.slice(1)
      .find((x) => x !== undefined);
    if (found !== undefined) return { what, kind: kindOf(found) };
  }
  return null;
}
const kindOf = (word: string): Kind | null =>
  word === 'device' ? null : /phone|mobile/.test(word) ? 'phone' : 'mac';

interface Device {
  id: string;
  name: string;
  isGone: boolean;
}
/** The devices of the owner that can be meant: never the one that the message came from, and those that are gone last. */
function meant(r: Reader, kind: Kind | null, own: string | null): Device[] {
  return r
    .prepare(
      `SELECT id, name, state FROM devices WHERE id IS NOT ?1 AND kind IN ('phone', 'mac') AND (?2 IS NULL OR kind = ?2)
       ORDER BY state = 'revoked', revoked_at DESC, created_at DESC`,
    )
    .all([own, kind])
    .map((d) => ({
      id: String(d['id']),
      name: insideQuotes(String(d['name'])),
      isGone: d['state'] === 'revoked',
    }));
}

const list = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const NOTHING_YET = 'Nothing has been changed yet.';

/** One line for each device, from its row and the vault's. It is the page of the losses in short (rule 36 of L81). */
export function whatOpens(r: Reader, { id, name, isGone }: Device): string {
  if (isGone && hadKey(r, id))
    return `“${name}” is removed and gets nothing new. What it had kept of your vault still opens there, but only with your own face or finger. A new key for the vault shuts it out of the rest for good.`;
  if (isGone) return `“${name}” is removed and opens nothing of your vault.`;
  if (openers(r).includes(id))
    return `“${name}” opens your vault, but only with your own face or finger. Whoever can unlock it can read your talks. Remove it if it is lost, and give the vault a new key.`;
  return `“${name}” opens nothing of your vault. Whoever can unlock it can read your talks. Remove it if it is lost.`;
}

function lostWords(r: Reader, found: readonly Device[], kind: Kind | null): string {
  const word = kind === 'phone' ? 'phone' : kind === 'mac' ? 'Mac' : 'device';
  const here = found.filter((d) => !d.isGone);
  const [one, ...more] = here;
  const [gone] = found;
  if (one !== undefined && more.length === 0)
    return `Is “${one.name}” the lost one? “Open” leads to where you remove it and give your vault a new key. ${NOTHING_YET}`;
  if (one !== undefined)
    return `Which one? ${list(here.map((d) => `“${d.name}”`))} are paired. “Open” leads to where you remove the lost one and give your vault a new key. ${NOTHING_YET}`;
  if (gone !== undefined) return whatOpens(r, gone);
  const last =
    ownerKeyOf(r) !== null && openers(r).length === 0 && wrapFor(r, PAPER) !== null && paperIs(r) !== 'waits'
      ? ' Your recovery key, typed at your Mac, opens the vault for a new one.'
      : '';
  return `No other ${word} of yours is paired here, so there is nothing to remove.${last}`;
}

const WHERE: Readonly<Partial<Record<string, string>>> = {
  login: 'the website of this login',
  card: 'the bank of this card',
};
/**
 * Whatever has a lock that this Mac opens, by its name and never its value: what is on "Always", and what a bot was given
 * before the owner's first Face ID in the vault. Whoever has this Mac may have seen it.
 */
export const openHere = (r: Reader): LossItem[] =>
  r
    .prepare(
      `SELECT kind, title FROM vault_items i WHERE state <> 'removed'
         AND EXISTS (SELECT 1 FROM vault_versions v WHERE v.item_id = i.id AND v.host_wrap IS NOT NULL)
       ORDER BY title, id`,
    )
    .all()
    .map((i) => ({
      ...{ step: STEP.vault, kind: 'vault', name: String(i['title']) },
      where: WHERE[String(i['kind'])] ?? 'where you got it, or where it is used',
    }));

/**
 * Answers without a model, as nothing may be guessed here (R-445). It says what is so and leads to the page. It removes
 * nothing and changes no key, and no bot has a tool that does: both are the owner's own acts on a device they hold.
 */
export function lostAnswer(m: FirstMessage): HandlerAnswer {
  const said = read(m.words);
  if (said === null) return 'pass';
  return {
    handled(t: Tx) {
      const own = t.prepare('SELECT device_id FROM messages WHERE id = ?').get([m.id])?.['device_id'];
      const found = meant(t, said.kind, typeof own === 'string' ? own : null);
      const here = found.filter((d) => !d.isGone);
      const named = here.length > 0 ? here : found.slice(0, 1);
      const isAnswer = said.what === 'asks' && named.length > 0;
      const text = isAnswer ? named.map((d) => whatOpens(t, d)).join('\n') : lostWords(t, found, said.kind);
      const [one, ...more] = named;
      const its = one !== undefined && more.length === 0 ? { id: one.id } : {};
      putNotice(t, {
        ...{ code: LOST, text, threadId: m.threadId, runId: m.runId },
        ...(found.length === 0 ? {} : { actions: ['open', 'ack'], opens: { place: 'lost_device', ...its } }),
      });
      return undefined;
    },
  };
}
