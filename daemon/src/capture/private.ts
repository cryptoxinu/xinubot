import type { FieldDef } from '../trackers/types.ts';
import { tokensOf } from './tokens.ts';

/**
 * Words of health, money and a child (rule 60). One of five letters or more stands for each word that begins with it. A
 * tracker that is private by mistake is still seen by whom it was told to; one that is open by mistake is seen by all.
 */
const PRIVATE: readonly string[] = `
  headache migraine pain ache sick ill illness symptom pill pills tablet medicine medication meds dose doses mg blood
  pressure pulse heart glucose sugar insulin fever weight weigh bmi mood anxiety anxious depress panic period cycle
  pregnan sleep slept insomnia cigarette smoke smoking alcohol beer beers wine drunk calorie diet therapy therapist
  doctor allergy allergies vomit nausea seizure asthma inhaler injection bowel stool sex ovulation
  kopfschmerz migräne schmerz krank fieber tablette medikament blutdruck puls zucker gewicht wiege gewogen schlaf
  geschlafen zigarette geraucht alkohol bier wein stimmung periode zyklus kalorien arzt therapie übelkeit spritze
  paid spent salary wage wages rent debt loan mortgage savings income bezahlt ausgegeben gehalt miete schulden kredit
  baby babies child children kid kids son daughter toddler nappy nappies diaper breastfed breastfeed kind kinder sohn
  tochter windel gestillt fläschchen`
  .trim()
  .split(/\s+/);
const EXACT: ReadonlySet<string> = new Set(PRIVATE);
const STEMS = PRIVATE.filter((w) => w.length >= 5);

/** Whether a tracker of these words and fields is for few eyes. */
export const isPrivate = (words: string, fields: readonly Pick<FieldDef, 'type'>[]): boolean =>
  fields.some((f) => f.type === 'money') ||
  tokensOf(words.replaceAll(/[_-]/g, ' ')).some(
    ({ word }) => EXACT.has(word) || STEMS.some((stem) => word.startsWith(stem)),
  );
