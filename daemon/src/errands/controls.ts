import type { ErrandObligation } from '@xinu/proto';
import { type PaymentFacts, isFree } from '../browser/classify.ts';
import type { FormFacts } from '../browser/types.ts';
import { isBooking, isNewAccount, isOrder, isPasswordChange, plainWords } from '../browser/write-words.ts';
import type { Control, ControlKind } from './types.ts';
import { isFinalWord, isStepWord } from './words.ts';

const books = (label: string): boolean => {
  const words = plainWords(label);
  return words !== null && isBooking(words) && !isOrder(words);
};

const makes = (label: string): boolean => isNewAccount(plainWords(label) ?? []);
/** It changes a password, or nobody can read what it does. */
const isTheirs = (label: string): boolean => {
  const words = plainWords(label);
  return words === null || isPasswordChange(words);
};

/**
 * What the form binds the owner to (rule 6). `none` takes the page's own words that nothing is charged, with everything on
 * it read and no word against it. To make an account it is enough that the page says nothing of money: the owner has
 * ordered one, and signs for it. A field for a card, a frame of a payment, a sum that is said to be due and a booking
 * beside any word of money are `payment`. All else is `unknown`, and the owner sees its last press.
 */
export function obligationOf(
  p: PaymentFacts,
  controls: readonly { name: string; submits: boolean }[],
  o: { isDue: boolean; makesAccount: boolean },
): ErrandObligation {
  if (p.fields > 0 || p.frames > 0) return 'payment';
  const sending = controls.filter((c) => c.submits);
  const saysMoney = p.amounts > 0 || p.chargeWords.length > 0;
  const isAccount = o.makesAccount || sending.some((c) => makes(c.name));
  const isQuiet = !o.isDue && !saysMoney && p.unreadable === 0 && !controls.some((c) => books(c.name));
  if ((isFree(p) || (isAccount && isQuiet)) && !sending.some((c) => isTheirs(c.name))) return 'none';
  return o.isDue || (saysMoney && controls.some((c) => books(c.name))) ? 'payment' : 'unknown';
}

export interface About {
  obligation: ErrandObligation;
  /** The step that the page says it is at. */
  step: { at: number; of: number } | null;
  /** By the word on a control of this very page: what the owner said of it. */
  known: Readonly<Record<string, 'step' | 'final'>>;
  /** The page takes the password of a new account. */
  makesAccount?: boolean;
}
type Class = Pick<Control, 'class' | 'why' | 'orders'>;
const say = (kind: ControlKind, why: string): Class => ({ class: kind, why });
const orders = (what: NonNullable<Control['orders']>, why: string): Class => ({
  ...say('order', why),
  orders: what,
});
/** One spelling for the word on a control. */
export const labelKey = (label: string): string => (plainWords(label) ?? [label]).join(' ').slice(0, 200);

/** What a press does is known, or it is asked (rule 6). One that orders or signs has a sheet of its own (R-711). */
export function classOf(c: FormFacts['controls'][number], o: About): Class {
  const { name } = c;
  if (c.class === 'password_change' && o.makesAccount !== true) return say('order', 'it changes a password');
  if (c.class === 'sign') return orders('sign', 'it signs in the name of the owner');
  if (c.class === 'order') return orders('purchase', 'it orders or pays');
  if (books(name))
    return o.obligation === 'none' && c.submits
      ? say('final', 'it books, and the page says that nothing is charged')
      : orders('purchase', 'it books, and nothing proves that it is free');
  const told = Object.hasOwn(o.known, labelKey(name)) ? o.known[labelKey(name)] : undefined;
  const [isStep, isFinal] = [isStepWord(name), isFinalWord(name)];
  const follows = o.step !== null && o.step.at < o.step.of;
  // Each page of a shop names the price. What only leads to the next one orders nothing yet.
  if (o.obligation === 'payment' && c.submits && !(isStep && follows))
    return orders('purchase', 'it sends a page that asks for money');
  // What the page says of its last step counts more than what was said of the button.
  if (o.step !== null && !follows && c.submits && (isStep || isFinal || told !== undefined))
    return say('final', 'it sends the last step');
  if (told !== undefined) return say(told, 'the owner said what it does');
  if (isStep && follows) return say('step', `the page says that step ${o.step?.at} of ${o.step?.of} is open`);
  if (o.makesAccount === true && c.submits && !follows && makes(name))
    return say('final', 'it makes the account');
  // With more to follow, a word of sending contradicts what the page says.
  if (isFinal && c.submits && !follows) return say('final', 'its word says that it sends the form');
  return say(
    'unknown',
    isStep ? 'nothing on the page says that more follows' : 'its word does not say what it does',
  );
}
