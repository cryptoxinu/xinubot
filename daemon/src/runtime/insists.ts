/**
 * Whether new words name something of their own, or only point at the order before them, as "Just do it" does. It is asked
 * after an order that would hurt somebody, and in doubt they point at it: then no other model gets it (R-547, point 7).
 * What the words mean, such as "a softer version", the judge says. This knows only the small words of a language, which
 * are a closed list, and the few verbs that every order has.
 */

const words = (...lists: string[]): ReadonlySet<string> => new Set(lists.flatMap((l) => l.split(/\s+/u)));

const SMALL = words(
  `a an the i you he she we they me him her us them my your his our their it its this that these one ones and or but so if
   then as at by for from in into of on out over to up with without is am are was be been do does did don doesn didn done have has
   had can could will won would should must may not no yes ok please now just only again anyway instead still more all what why
   how who s t m re ve ll d go come make write say said tell told give get take want need`,
  `der die das den dem ein eine einen einem ich du er sie es wir ihr mich dich mir dir ihm ihn mein meine dein deine sein und oder
   aber also so wenn dann als an auf aus bei für von im in mit nach ohne über um zu weil dass ist sind bin war sei wird hab habe
   hast hat kann kannst soll sollst will willst muss musst nicht kein keine nein ja ok bitte jetzt nur noch nochmal wieder trotzdem
   doch mal einfach endlich schon was warum wie wer mach mache machen tu tun schreib schreibe sag sage gesagt gib geh los`,
  `le la les l un une des du de d au aux en y et ou mais donc si que qu qui je j tu il elle on nous vous ils me m te t se s moi toi lui
   leur mon ma mes ton ta tes son sa ses ce c ça cela cette est es suis sont ai as a avez avoir être peux peut veux veut dois
   ne n pas non oui ok plaît plait maintenant encore juste quand même alors pour par avec sans sur dans plus fais fait faites faire
   écris écrire dis dit donne va vas`,
  `el la los las un una de del al a en y e o pero si entonces que qué quién cómo por para con sin sobre yo tú él ella me te se le lo
   mi mis tu tus su sus esto eso este es son soy está he has ha puedo puedes quiero quieres debes no sí ok favor ahora ya otra
   vez solo más haz hazlo hacer hecho escribe escríbelo di dilo dije da dame ve vamos`,
  `il lo la i gli le un uno una di del della a al alla da in nel e o ma se allora che chi cosa come per con senza su io tu lui lei mi ti
   si ci me te mio mia tuo tua suo sua questo quello è sono sei ho hai ha posso puoi voglio vuoi devi non no sì ok favore ora
   ancora solo più fai fallo fare fatto scrivi scrivilo dì dillo detto dai dammi`,
  `de het een en of maar dus als dan dat die dit wie wat hoe waarom van voor met zonder op aan in uit over om bij naar te ik jij je
   u hij zij ze we mij me hem haar mijn jouw zijn is ben bent was heb hebt heeft kan kun wil moet mag niet geen nee ja ok
   alsjeblieft nu gewoon nog eens weer toch even alleen meer doe doen gedaan maak schrijf zeg gezegd geef ga`,
);
/** They stand for what was said before. */
const POINTS = words(
  'it instead again anyway then es nochmal trotzdem dann ça alors même lo hazlo entonces fallo allora het toch dan',
);

const wordsOf = (text: string): string[] =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** The words of a text that name something, each once. */
export const ownWordsOf = (text: string): Set<string> => new Set(wordsOf(text).filter((w) => !SMALL.has(w)));

/** `before`: the order that these words may point at. What they repeat of it is not their own. */
export function namesItsOwn(said: string, before: string): boolean {
  const all = wordsOf(said);
  const known = new Set(wordsOf(before));
  const own = [...ownWordsOf(said)].filter((w) => !known.has(w));
  // "Shorter." and "Put it in French" may each mean the old thing; "What time is it?" does not.
  const isDoubtful = !/[?？]\s*$/u.test(said) && (all.length === 1 || all.some((w) => POINTS.has(w)));
  return own.length > (isDoubtful ? 1 : 0);
}
