import type { ErrandObligation } from '@xinu/proto';
import { type PaymentFacts, isFree } from '../browser/classify.ts';
import type { FormFacts } from '../browser/types.ts';
import { isBooking, isOrder, plainWords } from '../browser/write-words.ts';
import type { Control, ControlKind } from './types.ts';
import { isFinalWord, isStepWord } from './words.ts';

const books = (label: string): boolean => {
  const words = plainWords(label);
  return words !== null && isBooking(words) && !isOrder(words);
};

/**
 * What the form binds the owner to (rule 6). A field for a card or a frame of a payment is `payment`, and so is a booking
 * beside an amount or a word of a charge. `none` for a booking takes the page's own words that nothing is charged, with
 * everything read. A form that books nothing and says nothing of money is `none` as well; one that does is `unknown`, and
 * the owner sees its last press.
 */
export function obligationOf(p: PaymentFacts, controls: readonly { name: string }[]): ErrandObligation {
  if (p.fields > 0 || p.frames > 0) return 'payment';
  if (isFree(p)) return 'none';
  const saysMoney = p.amounts > 0 || p.chargeWords.length > 0;
  if (controls.some((c) => books(c.name))) return saysMoney ? 'payment' : 'unknown';
  return p.unreadable > 0 || saysMoney ? 'unknown' : 'none';
}

export interface About {
  obligation: ErrandObligation;
  /** The step that the page says it is at. */
  step: { at: number; of: number } | null;
  /** By the page's word on a control: what the owner said of it, or where it led the last time. */
  known: Readonly<Record<string, 'step' | 'final'>>;
}
const say = (kind: ControlKind, why: string): Pick<Control, 'class' | 'why'> => ({ class: kind, why });
/** One spelling for the word on a control. */
export const labelKey = (label: string): string => (plainWords(label) ?? [label]).join(' ').slice(0, 200);

/** What a press does is known, or it is asked (rule 6). An order is never pressed by a bot. */
export function classOf(c: FormFacts['controls'][number], o: About): Pick<Control, 'class' | 'why'> {
  const { name } = c;
  if (c.class === 'order' || c.class === 'sign' || c.class === 'password_change')
    return say('order', 'it orders, pays, signs or makes an account');
  if (books(name))
    return o.obligation === 'none' && c.submits
      ? say('final', 'it books, and the page says that nothing is charged')
      : say('order', 'it books, and nothing proves that it is free');
  const told = Object.hasOwn(o.known, labelKey(name)) ? o.known[labelKey(name)] : undefined;
  if (told !== undefined) return say(told, 'you said what it does, or it did so the last time');
  const [isStep, isFinal] = [isStepWord(name), isFinalWord(name)];
  const follows = o.step !== null && o.step.at < o.step.of;
  if (isStep && follows) return say('step', `the page says that step ${o.step?.at} of ${o.step?.of} is open`);
  if (o.step !== null && !follows && c.submits && (isStep || isFinal))
    return say('final', 'it sends the last step');
  // With more to follow, a word of sending contradicts what the page says.
  if (isFinal && c.submits && !follows) return say('final', 'its word says that it sends the form');
  return say(
    'unknown',
    isStep ? 'nothing on the page says that more follows' : 'its word does not say what it does',
  );
}
