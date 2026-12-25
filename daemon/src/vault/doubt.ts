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
);
/** "Melde dich mit … an und …": the end of the verb, and no part of the password. */
const LOGS_ON = /(?<!\p{L})(?:meld|logg?)e?(?!\p{L})/iu;
const ITS_END = /^(?:an|ein)$/;
const QUOTE = /["'“”„«»‘’`]/;
/** A comma ends a password already, so a job behind one is a job. */
const isAnd = (t: Token | undefined): boolean => t !== undefined && AND.test(t.text.toLowerCase());

/** How the words from `at` go on: a job begins, it may, or nothing joins them. */
export function goesOn(list: readonly Token[], at: number): 'job' | 'maybe' | null {
  const first = bare(list[at]?.text ?? '');
  const isDoneTo = (i: number): boolean => list[i + 1] !== undefined && !/[.;!?]$/.test(list[i]!.text);
  if (THEN.test(first)) return 'job';
  if (/,$/.test(list[at - 1]?.text ?? '') && JOBS.has(first) && isDoneTo(at)) return 'job';
  if (!isAnd(list[at])) return null;
  let next = at + 1;
  while (POLITE.test(bare(list[next]?.text ?? ''))) next++;
  const word = bare(list[next]?.text ?? '');
  if (THEN.test(word)) return 'job';
  // "Wait and see", "rock and roll": a job is done to something.
  return JOBS.has(word) && isDoneTo(next) ? 'job' : 'maybe';
}

/**
 * One word before what looks like a job. "Marmaladejar7 and check" is over, but "live and let die" can be a password: a
 * plain word is in doubt, unless the job says that it is one, "and then check", "and please check".
 */
function mayGoOn(word: string, after: string): boolean {
  const list = tokens(word + after);
  const isSaidAsJob = [THEN, POLITE].some((r) => r.test(bare(list[2]?.text ?? '')));
  return isPlain(word) && isAnd(list[1]) && !isSaidAsJob && goesOn(list, 1) === 'job';
}

/** So many words of a password nobody has linked to it are looked at for the job behind them. */
const MOST_BEFORE_A_JOB = 6;
const GIVES = /^(?:with|using|use|via|enter|type|mit|nimm|benutze|verwende|con|usa|usando|avec|utilise)$/;
/** "The password from the vault", "I gave you", "zurücksetzen": which password it is, or what is done with it. */
const SAYS_WHICH =
  /^(?:with|from|for|of|at|in|on|to|by|under|here|there|below|above|again|i|we|you|he|she|they|who|that|which|aus|von|vom|für|fürs|im|am|auf|bei|beim|unter|nochmal|wieder|hier|dort|unten|oben|ich|wir|du|er|sie|den|das|de|del|para|por|en|aquí|ahí|abajo|arriba|otra|que|yo|zurück\p{L}+|(?:ein|an|ab)(?:geben|tippen|melden|loggen|fragen|gefragt)|\p{L}+(?:ada|ado|ida|ido))$/u;
const ARTICLE = /^(?:the|my|our|this|dem|das|meinem|unserem|la|mi|el|le|mon)$/;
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
export function endOfWords(text: string, f: Found): Found {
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
  if (count < 2)
    return mayGoOn(text.slice(f.start, end), text.slice(end)) ? { ...f, end, doubt: {} } : { ...f, end };
  return { ...f, end, doubt: first === undefined ? {} : { first } };
}
