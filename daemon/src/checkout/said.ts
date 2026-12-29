import { isOneSite, siteOf } from '../browser/page/tab.ts';
import type { PageView } from '../browser/tabs.ts';
import { referenceIn } from '../errands/words.ts';
import { ordersOf } from './buttons.ts';

/** What stands on the page after the press, as far as it says something of the payment. */
export interface Said {
  /** The sentences that say that the order is there, and those that say that the card was refused. */
  placed: string[];
  declined: string[];
  /** The number of the order. */
  ref: string | null;
  /** Somebody else asks something there: the bank of the owner. */
  isBank: boolean;
  /** The buttons that still order. */
  buttons: string[];
}

const PLACED =
  /\border (?:is |has been |was |now )?(?:confirmed|placed|received|complete)\b|\bthank(?:s| you) for (?:your )?(?:order|purchase|payment|buying)\b|\bpayment (?:was |is |has been )?(?:successful|received|complete|accepted|approved)\b|\bpurchase (?:is |was )?(?:complete|confirmed|successful)\b|\bwe(?:['’]ve| have) (?:received|got) your (?:order|payment)\b|\bsuccessfully (?:paid|purchased|ordered)\b/i;
/** Only a clear no. "Something went wrong" says nothing of whether the bank has paid. */
const DECLINED =
  /^(?:(?:your|the|this) )?(?:card|payment|transaction) (?:was |has been |is )?(?:declined|refused|rejected|not accepted|failed)[.!]?$/i;
const NOT = /\b(?:not|once|when|if|after|until|to complete|cannot|could)\b/i;
const OF_BANK = /3-?d-?s(?:ecure)?\b|three-ds|3ds|\bacs\b|challenge|authenticat/i;

const sentencesOf = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s !== '' && s.length < 400);

const isPlacedLine = (s: string): boolean => PLACED.test(s) && !NOT.test(s) && !s.endsWith('?');
/** Whether a text says that the order is there or that it was paid. */
export const saysPlaced = (text: string): boolean => sentencesOf(text).some(isPlacedLine);

export async function saidOf(page: PageView, shop: string): Promise<Said> {
  const { text, said, origin } = await page.form();
  const isAtShop = isOneSite(siteOf(origin), siteOf(shop));
  const all = [...new Set([text, ...said.map((d) => d.text)].flatMap(sentencesOf))];
  return {
    // Another site can say so of something else.
    placed: isAtShop ? all.filter(isPlacedLine) : [],
    declined: isAtShop ? all.filter((s) => DECLINED.test(s)) : [],
    ref: isAtShop ? referenceIn(text) : null,
    isBank: !isAtShop || (await asksInFrame(page)),
    buttons: ordersOf(page).map((b) => b.name),
  };
}
/** The question of a bank in a frame that a person sees. */
async function asksInFrame(page: PageView): Promise<boolean> {
  for (const frame of page.page.frames()) {
    if (frame === page.page.mainFrame() || !OF_BANK.test(frame.url())) continue;
    const el = await frame.frameElement().catch(() => null);
    const box = (await el?.boundingBox().catch(() => null)) ?? null;
    await el?.dispose().catch(() => undefined);
    if (box !== null && box.width >= 200 && box.height >= 150) return true;
  }
  return false;
}

const isNew = (now: readonly string[], before: readonly string[]): boolean =>
  now.some((s) => !before.includes(s));
/** The page says something that it did not say before the press. */
export const isPlaced = (now: Said, before: Said): boolean =>
  isNew(now.placed, before.placed) && !isNew(now.declined, before.declined);
export const isDeclined = (now: Said, before: Said): boolean =>
  !now.isBank &&
  now.ref === null &&
  now.placed.length === 0 &&
  isNew(
    now.declined.filter((line) => DECLINED.test(line)),
    before.declined,
  );
export const ordersStill = (now: Said, button: string): boolean => now.buttons.includes(button);
