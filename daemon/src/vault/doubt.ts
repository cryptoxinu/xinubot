import { ABOUT_A_VALUE } from '../redact/patterns.ts';
import { withoutMark } from './asked.ts';
import { cueOf } from './cues.ts';
import type { Found } from './kinds.ts';
import { isOrdinary } from './ordinary.ts';
import { CHAT, OTHER_WAY, REMARK } from './phrases.ts';
import { NUMBER_WORDS, type Token, bare, hasDigit, isPlain, isSpoken, tokens, wordSet } from './text.ts';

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
export const THEN =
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
/** Words that only a sentence needs. With `REMARK`, the articles and who does it, they show how the words are built. */
const JOINERY =
  /^(?:about|after|as|at|because|before|by|can|could|did|do|does|every|for|from|had|has|have|how|if|in|into|me|him|of|on|once|over|so|than|that|them|there|through|to|until|us|was|were|what|when|where|which|while|why|will|without|would)$/;
/** These open a part of a sentence as well: "under my name", "only if". Behind the word for a secret they show nothing. */
const OPENS =
  /^(?:above|across|against|along|although|among|around|behind|below|beside|besides|between|beyond|despite|during|even|except|inside|near|only|onto|outside|since|though|till|towards?|under|unless|unlike|upon|whenever|wherever|whether|within)$/;
const WHOSE = /^(?:the|a|an|my|our|your|his|her|their|its|these|those)$/;
const WHO = /^(?:i|we|you|he|she|they|it)$/;
const IS = /^(?:is|are|am|it['’]?s|ist|es|est|è|é)$/;
/** What a side clause begins with, and what stands for a value in one: "because the word is marigold". */
const CLAUSE =
  /^(?:after|although|because|before|if|once|since|that|though|till|unless|until|when|whenever|where|whether|while)$/;
const STANDS_FOR_IT = /^(?:answer|first|last|name|ones?|other|phrase|rest|second|thing|word)$/;
const MOST_OF_A_THING = 4;
/** "Only if the bakery is closed": said of a thing in a side clause that ends the sentence, so this "is" gives nothing. */
function isOfAThing(list: readonly Token[], is: number, to: number): boolean {
  if (list.slice(is, to).some((t) => /[,;:]$/.test(t.text))) return false;
  const before = list.slice(Math.max(0, is - MOST_OF_A_THING), is).map((t) => bare(t.text));
  const [whose = '', ...thing] = before.slice(before.findLastIndex((w) => CLAUSE.test(w)) + 1);
  const isClause = before.some((w) => CLAUSE.test(w));
  const isOther = (w: string): boolean => cueOf(w) === undefined && !STANDS_FOR_IT.test(w);
  return isClause && WHOSE.test(whose) && thing.length > 0 && thing.every(isOther);
}
const gives = (word: string): boolean => GIVES.test(word) || PUTS.test(word);
/** A number in words can be a code, so it shows nothing. */
const isJoinery = (word: string): boolean =>
  !NUMBER_WORDS.has(word) && (REMARK.has(word) || JOINERY.test(word) || IS.test(word));
/** A word that is no value among others of its sort. The vault is where a value is, and none itself. */
const isOfTalk = (word: string): boolean =>
  !NUMBER_WORDS.has(word) &&
  (isJoinery(word) ||
    gives(word) ||
    AND.test(word) ||
    JOBS.has(word) ||
    word === 'vault' ||
    isOrdinary(word));
/** These give a value, and as often they do something else: "as soon as", "take the list to Kim". */
const LOOSE = /^(?:as|take|try|put|fill|provide|supply|submit)$/;
const ACCOUNT =
  /^(?:accounts?|logins?|profile|credentials|details|passwords?|e-?mail|username|address|card|one)$/;
const INTO = /^(?:in|into|to|on|onto|at|for|under)$/;
/** "Today", "again": never a value, also alone. */
const isNever = (word: string): boolean => CHAT.has(word) || ABOUT_A_VALUE.has(word);

/**
 * Whether these words are built like a sentence: "have the list read", "before noon". A name and a password stand bare,
 * "robin marigold", and so does a passphrase, "let it snow". In doubt they are none. `isAsked`: an "and" or a "please"
 * leads on to them.
 */
function isSentence(words: readonly string[], isAsked: boolean): boolean {
  const [first = '', second = ''] = words;
  if (words.every(isNever)) return true;
  if (words.length < 2) return false;
  // "Mow the lawn": something is done to a thing, whatever the word for it is.
  if (WHOSE.test(second) && words.length > 2 && (isAsked || isOfTalk(first))) return true;
  if (words.every(isOfTalk) && (isJoinery(first) || (isAsked && words.some(isJoinery)))) return true;
  if (words.length > 2 && WHO.test(first)) return true;
  // "For robin marigold" gives something, and "the great marigold" can be a value.
  if (words.length > 2 && [JOINERY, OPENS, IS].some((r) => r.test(first))) return isOfTalk(second);
  const at = words.findIndex(isJoinery);
  return at > 0 && words.slice(0, at).every(isAsked ? isOfTalk : isNever);
}

/**
 * Where a value may begin in the words that follow a site to sign in to; null: nowhere. It stands there bare, "robin
 * marigold", or something gives it: "with marigold", "and use the password marigold", "it is marigold". From there on
 * everything may be it. An order and a sentence that give nothing are free, whatever words they are made of.
 * `isAsked`: an order can begin here, as on a line of its own.
 */
export function givenBehind(
  list: readonly Token[],
  from: number,
  to: number,
  isAsked = /,$/.test(list[from - 1]?.text ?? ''),
): number | null {
  let i = from;
  const wordAt = (n: number): string => (n <= to ? bare(list[n]!.text) : '');
  const wordsFrom = (n: number): string[] => list.slice(n, to + 1).map((t) => bare(t.text));
  for (; i <= to; i++) {
    const isJoin = isAnd(list[i]) || THEN.test(wordAt(i)) || wordAt(i) === DUTCH_AND;
    if (!isJoin && !POLITE.test(wordAt(i))) {
      // "Again and check": the word belongs to the sign-in. Read the order for a value of its own.
      const word = wordAt(i);
      if (i === to || !isNever(word) || gives(word) || namesWord(word) || goesOn(list, i + 1) !== 'job')
        break;
    }
    isAsked = true;
  }
  if (i > to || (i === to && /^thanks$/.test(wordAt(i)))) return null;
  let isOrder = false;
  if (!gives(wordAt(i)) && !namesWord(wordAt(i))) {
    let at = i;
    if (isAsked && ASKS.test(wordAt(i))) at += 1;
    else if (isAsked && ASKS.test(wordsAt(list, i))) at += 2;
    const isJob = [JOBS, DUTCH_JOBS].some((jobs) => jobs.has(wordAt(at))) || FOR_ME.test(wordAt(at));
    isOrder = isAsked && isJob && isDoneTo(list, at);
    if (!isOrder && !isSentence(wordsFrom(i), isAsked)) return from;
    if (isOrder) i = at;
  }
  const isGiver = (n: number): boolean =>
    gives(wordAt(n)) || (!isOrder && IS.test(wordAt(n)) && !isOfAThing(list, n, to));
  while (i <= to && !isGiver(i) && !namesWord(wordAt(i))) i++;
  const isSaid = IS.test(wordAt(i));
  const isLoose = LOOSE.test(wordAt(i));
  const by = wordAt(i);
  if (isGiver(i)) i++;
  const article = i;
  while (i <= to && ARTICLE.test(wordAt(i))) i++;
  if (i > to) return null;
  // "Use my work account" and "with Google" say how to sign in. Check what follows them separately.
  const account =
    i > article
      ? list.findIndex((t, n) => n >= i && n <= Math.min(i + 2, to) && ACCOUNT.test(bare(t.text)))
      : -1;
  const way = OTHER_WAY.has(wordAt(i)) && !NUMBER_WORDS.has(wordAt(i)) ? i : account;
  if (way >= 0 && (way === to || isAnd(list[way + 1]) || /,$/.test(list[way]!.text)))
    return way === to ? null : afterObject(list, way + 1, to);
  // A search or a form can also be the object of the order.
  if (isAsked && /^(?:type|put|enter|fill|use)$/.test(by)) {
    const target = list.findIndex(
      (t, n) => n >= i && n < to && INTO.test(bare(t.text)) && ARTICLE.test(wordAt(n + 1)),
    );
    if (
      target >= i &&
      !wordsFrom(i)
        .slice(0, target - i)
        .some(namesWord)
    )
      return afterObject(list, target + 1, to);
    if (i > article && wordAt(i + 1) === 'to' && beginsOrder(list, i + 2))
      return givenBehind(list, i + 2, to, true);
  }
  // "Use my password and check my orders". Else a second word can be the value itself.
  if (namesWord(wordAt(i))) return i === to ? null : behindIts(list, i, to);
  const isThing = i > article && WHOSE.test(wordAt(i - 1));
  // "With the results and …": a value alone has no article.
  if (isThing && (i === to || isAnd(list[i + 1]) || /,$/.test(list[i]!.text)))
    return i === to ? null : givenBehind(list, i + 1, to);
  const [next = '', after = ''] = wordsFrom(i);
  // "What is the status of my order"
  if (isSaid && isThing && isJoinery(after)) {
    const more = list.findIndex(
      (t, n) => n > i && n <= to && (isAnd(t) || gives(wordAt(n)) || namesWord(wordAt(n))),
    );
    return more < 0 ? null : givenBehind(list, more, to);
  }
  // "As soon as you can", "with all my orders", "what is new". A passphrase begins with no such word: "with let it snow".
  const isBuilt = isThing || isLoose || isJoinery(next) || (isSaid && (i === to || !JOBS.has(next)));
  return isBuilt ? behindTalk(list, i, to) : i;
}
/** An order after a named account or a field can use a verb that is not in the list of jobs. */
function afterObject(list: readonly Token[], from: number, to: number): number | null {
  const next = list.findIndex(
    (t, i) => i >= from && i <= to && (gives(bare(t.text)) || namesWord(bare(t.text))),
  );
  if (next >= 0) return givenBehind(list, next, to);
  return isAnd(list[from]) && from + 1 === to ? to : null;
}
/** The same behind the word for a secret: its value, which one it is, or what else is to be done. */
function behindIts(list: readonly Token[], name: number, to: number): number | null {
  const next = name + 1;
  if (isAnd(list[next]) || /,$/.test(list[name]!.text)) return givenBehind(list, next, to);
  const first = bare(list[next]!.text);
  // "In my vault", "you have saved".
  return next < to && (JOINERY.test(first) || WHO.test(first)) ? behindTalk(list, next, to) : next;
}
/** Up to an "and" these words are talk, and what comes after it is looked at by itself. Else they may be a value. */
function behindTalk(list: readonly Token[], from: number, to: number): number | null {
  const and = list.findIndex((t, i) => i > from && i <= to && isAnd(t));
  const words = list.slice(from, and < 0 ? to + 1 : and).map((t) => bare(t.text));
  if (!words.every(isOfTalk) || words.some(namesWord)) return from;
  return and < 0 ? null : givenBehind(list, and, to);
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
