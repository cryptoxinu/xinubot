import { withoutMark } from './asked.ts';
import { cueOf } from './cues.ts';
import type { Found } from './kinds.ts';
import { isOrdinary } from './ordinary.ts';
import { type Token, bare, hasDigit, isPlain, isSpoken, tokens, wordSet } from './text.ts';

/*
 * Where a password of plain words ends, when the owner went on: "the password marmaladejar7 and check award fares" is a
 * password and a job. The words themselves do not say it, so the end is sure only before a job, and else it is a doubt:
 * "salt and pepper". In doubt all of it goes out of the message, the shorter reading is tried first and the longer one
 * lies beside it.
 */

const AND = /^(?:and|&|und|sowie|y|e|et|plus)$/;
/** The Dutch "and" is the Spanish "in", so it counts only before a Dutch order. */
const DUTCH_AND = 'en';
/** One of these alone says that something comes after it. */
const THEN =
  /^(?:then|afterwards|dann|danach|anschließend|luego|después|entonces|puis|ensuite|poi|depois|dan)$/;
/** Between the two and the job: "and also please check". */
const POLITE =
  /^(?:also|please|pls|just|now|auch|bitte|mal|gleich|jetzt|también|tambien|porfa|por|favor|ya|ahora)$/;
/** What somebody has done for them, as the first word of an order. */
const JOBS = wordSet(
  'add archive ask book bring buy call cancel change check choose click clear close collect compare confirm copy count create',
  'delete download draft email enter export fetch file fill find finish forward get give go grab import keep let list log look',
  'mail make mark message move note open order pay pick post print pull put read remember remind remove renew reply report',
  'reserve reset save scan schedule search see sell send set share show sign sort start stop store submit summarise summarize',
  'switch take tell text track transfer try turn update upload use verify wait watch write',
  'änder ändere antworte bestell bestelle bezahl bezahle buch buche druck drucke erinner erinnere erneuere exportiere finde',
  'frag frage füge geh gehe gib guck hol hole importiere kauf kaufe klick klicke kopier kopiere kündige lad lade leg lege leite',
  'lies lösch lösche mach mache melde merk nimm notier notiere öffne prüf prüfe reservier reserviere ruf rufe sag sage schau',
  'schaue schick schicke schreib schreibe sende sieh speicher speichere starte stell stelle such suche teile trag trage',
  'überprüfe überweise vergleich vergleiche warte zahl zahle zeig zeige',
  'abre actualiza añade apunta avisa baja borra busca cambia cancela comparte compara compra comprueba confirma consulta copia',
  'crea descarga di dile dime elige elimina encuentra entra envía envia escribe exporta guarda haz importa imprime inicia lee',
  'llama llena manda marca mira muestra mueve paga pide pon pregunta recuerda recuérdame rellena renueva reserva responde',
  'revisa saca sube toma trae transfiere ve verifica',
  'ajoute annule appelle cherche compare envoie imprime ouvre paie regarde réserve télécharge vérifie',
  'achète choisis commande confirme continue copie crée dis donne écris fais lis mets montre note paye prends rappelle renvoie',
  'supprime trouve va vois',
  'apply browse check-in continue fix format generate grant help install invite join load manage notify order pull push raise',
  'rebook recharge redeem refill refresh register reload reorder replace request reschedule restart restock resume return',
  'review rewrite run select ship skip sort subscribe swap sync top unsubscribe upgrade view visit withdraw',
  'gleiche hinterleg hinterlege ordne reklamier reklamiere sortier sortiere storniere storno zieh ziehe',
  'averigua cancélame coge contrata devuelve haznos mete pregúntales prepara programa solicita',
  'aggiungi annulla apri cancella cerca compra confronta conferma controlla copia crea fai guarda leggi manda metti ordina paga',
  'prendi prenota rinnova rispondi salva scarica scegli scrivi segna sposta stampa trova vai vedi verifica',
  'abra adicione altere anota baixa baixe cancele compre confira confirme diga encontra encontre envie escreva escreve faça faz',
  'busca marque mostra mostre olha paga pague pede peça procura procure renova renove salve veja verifique',
);
const DUTCH_JOBS = wordSet(
  'annuleer antwoord bekijk bel bestel betaal bevestig boek download geef haal kies kijk koop laat lees maak neem noteer open',
  'print regel reserveer schrijf stel stuur toon vergelijk verleng verplaats verwijder vind voeg vraag zeg zet zoek',
);
/** "Búscame", "trovami", "trouve-moi": what is to be done, with whom it is for in the same word. */
const FOR_ME =
  /^(?:\p{L}*[áéíóú]\p{L}*[aei](?:me|nos|lo|la|los|las|le|les|melo|mela|melos|melas)|d(?:ime|ame|inos|anos)|haz(?:me|nos)|pon(?:me|nos)|\p{L}{2,}[aei](?:mi|melo|mela|meli|mele)|(?:dim|dam|fam)mi|\p{L}{2,}-(?:moi|nous|le|la|les|lui|leur|me|nos))$/u;
/** "And could you", "und kannst du", "and I want": somebody begins to ask for something. */
const ASKS =
  /^(?:(?:could|can|would|will) (?:you|we)|(?:i|we) (?:want|need|would|wanted|['’]d)|i['’]d|let (?:me|us)|(?:kannst|könntest|würdest) du|ich (?:will|möchte|brauche|hätte)|(?:puedes|podrías|quiero|necesito|quisiera)(?: \p{L}+)?|(?:peux|pourrais)-tu|(?:tu|je) (?:peux|pourrais|veux|voudrais)|(?:puoi|potresti|voglio|vorrei)(?: \p{L}+)?|(?:pode|podes|poderia|quero|preciso)(?: \p{L}+)?|(?:kun|kan|wil) je|ik (?:wil|moet))$/u;
/** "Melde dich mit … an und …", "geh mit … rein", "type … in": the end of the verb, and no part of the password. */
const LOGS_ON = /(?<!\p{L})(?:(?:meld|logg?|geh|komm|gib|tipp|wähl)e?|type|key|punch|put|pop)(?!\p{L})/iu;
const ITS_END = /^(?:an|ein|rein|hinein|herein|in)$/;
const QUOTE = /["'“”„«»‘’`]/;
/** A comma ends a password already, so a job behind one is a job. */
const isAnd = (t: Token | undefined): boolean => t !== undefined && AND.test(t.text.toLowerCase());

/** "Get me to Leeds": a job, and what it is done to. "Wait and see", "rock and roll" have none. */
const isDoneTo = (list: readonly Token[], i: number): boolean =>
  list[i + 1] !== undefined && !/[.;!?]$/.test(list[i]!.text);
export const beginsOrder = (list: readonly Token[], i: number): boolean =>
  JOBS.has(bare(list[i]?.text ?? '')) && isDoneTo(list, i);

/** The two words from `at`, as they are said. */
const wordsAt = (list: readonly Token[], at: number): string =>
  list
    .slice(at, at + 2)
    .map((t) => bare(t.text))
    .join(' ');
const SAYS_WHAT_FOR =
  /^(?:(?:you|we|i|they) (?:can|could|will|get|should)|(?:kannst|kommst) du|damit (?:kannst|kommst)|(?:tu peux|on peut))$/u;

/** How the words from `at` go on: a job begins, it may, or nothing joins them. */
export function goesOn(list: readonly Token[], at: number): 'job' | 'maybe' | null {
  const first = bare(list[at]?.text ?? '');
  if (THEN.test(first)) return 'job';
  if (/,$/.test(list[at - 1]?.text ?? '') && beginsOrder(list, at)) return 'job';
  const isDutch = first === DUTCH_AND && DUTCH_JOBS.has(bare(list[at + 1]?.text ?? ''));
  if (isDutch) return isDoneTo(list, at + 1) ? 'job' : 'maybe';
  // "The password hazelnut you can get in with"
  if (SAYS_WHAT_FOR.test(wordsAt(list, at))) return 'maybe';
  if (!isAnd(list[at])) return null;
  let next = at + 1;
  while (POLITE.test(bare(list[next]?.text ?? ''))) next++;
  const word = bare(list[next]?.text ?? '');
  if (THEN.test(word) || ASKS.test(wordsAt(list, next))) return 'job';
  if (FOR_ME.test(word) && isDoneTo(list, next)) return 'job';
  return beginsOrder(list, next) ? 'job' : 'maybe';
}

/** What else a value is given with: "and put marigold in". */
const PUTS = /^(?:as|put|fill|key|punch|pop|paste|submit|supply|provide)$/;
/** A word for a secret that can be a plain word. The balance of an account is none, and a number is seen by itself. */
const namesWord = (word: string): boolean => {
  const cue = cueOf(word);
  return (
    cue !== undefined && cue.place !== true && (cue.kind === 'code' || !/^(?:number|id)$/.test(cue.want))
  );
};
/**
 * Where a value may begin in the words that follow a site to sign in to; null: nowhere. They are free only when they are
 * an order from end to end, "and check my orders". "Then" alone is none, and in an order that gives something, "and use
 * the password marigold", everything from there on may be it.
 */
export function givenBehind(list: readonly Token[], from: number, to: number): number | null {
  let i = from;
  const wordAt = (n: number): string => (n <= to ? bare(list[n]!.text) : '');
  const gives = (word: string): boolean => GIVES.test(word) || PUTS.test(word);
  let joins = /,$/.test(list[from - 1]?.text ?? '');
  for (; i <= to; i++) {
    const isJoin = isAnd(list[i]) || THEN.test(wordAt(i)) || wordAt(i) === DUTCH_AND;
    if (!isJoin && !POLITE.test(wordAt(i))) break;
    joins ||= isJoin;
  }
  if (i > to || (i === to && /^thanks$/.test(wordAt(i)))) return null;
  if (!gives(wordAt(i))) {
    if (!joins) return from;
    if (ASKS.test(wordAt(i))) i += 1;
    else if (ASKS.test(wordsAt(list, i))) i += 2;
    const isOrder = [JOBS, DUTCH_JOBS].some((jobs) => jobs.has(wordAt(i))) || FOR_ME.test(wordAt(i));
    if (!isOrder || !isDoneTo(list, i)) return from;
  }
  while (i <= to && !gives(wordAt(i)) && !namesWord(wordAt(i))) i++;
  if (gives(wordAt(i))) i++;
  while (i <= to && ARTICLE.test(wordAt(i))) i++;
  // One word says what is given. A second one can be the value itself.
  if (namesWord(wordAt(i))) i++;
  return i <= to ? i : null;
}

/**
 * One word before what looks like a job. "Marmaladejar7 and check" is over, but "live and let die" can be a password: a
 * plain word is in doubt, unless the job says that it is one, "and then check", "and please check".
 */
function mayGoOn(word: string, after: string): boolean {
  const list = tokens(word + after);
  const isSaidAsJob =
    [THEN, POLITE, FOR_ME].some((r) => r.test(bare(list[2]?.text ?? ''))) || ASKS.test(wordsAt(list, 2));
  return isPlain(word) && isAnd(list[1]) && !isSaidAsJob && goesOn(list, 1) === 'job';
}

/** So many words of a password nobody has linked to it are looked at for the job behind them. */
const MOST_BEFORE_A_JOB = 6;
export const GIVES =
  /^(?:with|using|use|via|enter|type|try|take|mit|nimm|gib|gebe|tippe?|benutze?|verwende|con|usa|usando|avec|utilise|com|use|met|gebruik)$/;
/** "The password from the vault", "I gave you", "zurücksetzen": which password it is, or what is done with it. */
const SAYS_WHICH =
  /^(?:with|from|for|of|at|in|on|to|by|under|here|there|below|above|again|i|we|you|he|she|they|who|that|which|aus|von|vom|für|fürs|im|am|auf|bei|beim|unter|nochmal|wieder|weiter|ein|rein|hier|dort|unten|oben|ich|wir|du|er|sie|den|das|de|del|para|por|en|aquí|ahí|abajo|arriba|otra|que|yo|zurück\p{L}+|(?:ein|an|ab)(?:geben|tippen|melden|loggen|fragen|gefragt)|\p{L}+(?:ada|ado|ida|ido))$/u;
const ARTICLE = /^(?:the|my|our|this|dem|das|meinem|unserem|la|mi|el|le|mon|mot|de|a|minha|het|mijn)$/;
/**
 * "Log in with the password marmalade and check my balance", "sign in, password sunny side up, and get …": no "is", but
 * the words between the name and the job can be nothing else. Gives the place of the last one.
 */
export function beforeJob(list: readonly Token[], name: number): number | undefined {
  const from = name + 1;
  let lead = name - 1;
  while (ARTICLE.test(bare(list[lead]?.text ?? ''))) lead--;
  const isGiven = lead < 0 || GIVES.test(bare(list[lead]!.text)) || /[.,;:]$/.test(list[lead]!.text);
  if (!isGiven || /[.,;!?]$/.test(list[name]!.text)) return undefined;
  const first = list[from]?.text ?? '';
  if (SAYS_WHICH.test(bare(first))) return undefined;
  // "Type the password twice and then save": alone, a word of every day is none.
  const isOne = goesOn(list, from + 1) === 'job';
  if (isOne && isOrdinary(first)) return undefined;
  for (let i = from + 1; i < list.length && i <= from + MOST_BEFORE_A_JOB; i++) {
    if (goesOn(list, i) === 'job') return i - 1;
    if (/[.;!?]$/.test(list[i - 1]!.text)) return undefined;
  }
  return undefined;
}

const WORKS = /^(?:works?|worked|opens|funktioniert|klappt|funciona|marche|fonctionne|funziona|werkt)$/;
/** "The password hazelnut works there": one word that is none of every day, and that it does its work. */
export const thatWorks = (list: readonly Token[], name: number): number | undefined => {
  const first = list[name + 1];
  if (first === undefined || /[.,;:!?]$/.test(list[name]!.text + first.text)) return undefined;
  const isNone = SAYS_WHICH.test(bare(first.text)) || isOrdinary(first.text) || bare(first.text).length < 4;
  return !isNone && WORKS.test(bare(list[name + 2]?.text ?? '')) ? name + 1 : undefined;
};

/** What a password can begin with that is said of one as well: "open sesame forty two". */
const BEGINS =
  /^(?:correct|open|closed|lost|late|full|empty|safe|strong|broken|true|gone|old|new|good|fine|done|same)$/;
export const isBeginning = (word: string): boolean => BEGINS.test(word);
/** The first word of a value whose beginning code took for words about it. */
export function beginning(list: readonly Token[], name: number, at: number): number {
  const before = list.slice(name + 1, at);
  return before.length > 0 && before.every((t) => BEGINS.test(t.text.toLowerCase())) ? name + 1 : at;
}

/**
 * A password that was taken by the word beside it, up to the job behind it, or with the doubt where it ends. What the
 * reader names is never cut, as it may know the whole: a job behind it is a doubt then.
 */
export const endOfWords = (text: string, f: Found): Found =>
  // What code finds has lost the mark of a question already.
  ended(text, f.by === 'reader' ? withoutMark(text, f) : f);
function ended(text: string, f: Found): Found {
  const value = text.slice(f.start, f.end);
  if (!/^(?:word|reader)$/.test(f.by) || !/^(?:password|text|key)$/.test(f.field)) return f;
  if (!/\s/.test(value))
    return f.by === 'word' && mayGoOn(value, text.slice(f.end)) ? { ...f, doubt: {} } : f;
  if (QUOTE.test(text[f.start - 1] ?? '') || QUOTE.test(value[0] ?? '')) return f;
  const list = tokens(text.slice(f.start)).map((t) => ({
    ...t,
    start: t.start + f.start,
    end: t.end + f.start,
  }));
  const words = list.filter((t) => t.start < f.end);
  // Spoken figures and signs are one value, however many words they have.
  if (words.every((t) => isSpoken(bare(t.text)) || hasDigit(t.text))) return f;
  const isLoggingOn = LOGS_ON.test(
    text
      .slice(0, f.start)
      .split(/[.!?\n]/)
      .at(-1) ?? '',
  );
  let first: number | undefined;
  let end = f.end;
  let count = words.length;
  for (const i of words.keys()) {
    const how = i === 0 ? null : goesOn(list, i);
    if (how === null) continue;
    const isItsEnd = isLoggingOn && i > 1 && ITS_END.test(bare(list[i - 1]!.text));
    const last = list[isItsEnd ? i - 2 : i - 1]!;
    if (how === 'job' && f.by === 'word') {
      [end, count] = [last.end, list.indexOf(last) + 1];
      break;
    }
    first ??= last.end - f.start;
  }
  const [before, ends] = [list[count - 2], list[count - 1]];
  if (isLoggingOn && before !== undefined && ends?.end === end && ITS_END.test(bare(ends.text)))
    [end, count] = [before.end, count - 1];
  if (count < 2)
    return mayGoOn(text.slice(f.start, end), text.slice(end)) ? { ...f, end, doubt: {} } : { ...f, end };
  return { ...f, end, doubt: first === undefined ? {} : { first } };
}
