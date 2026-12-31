import { at, holds, isWhole, list, plainWords } from '../browser/write-words.ts';

/** The reviewed lists of words on forms, in English, German, French and Spanish. Without accents, in small letters. */

/** It leads to the next page of a form. Alone it proves nothing: some of them send. */
const STEP = list(`
  next, next step, next page, continue, save and continue, save and next, go on, proceed, continue to*, forward
  weiter, weiter zu*, nachster schritt, nachste seite, fortfahren, speichern und weiter, naechster schritt, naechste seite
  suivant, etape suivante, page suivante, continuer, enregistrer et continuer, poursuivre
  siguiente, siguiente paso, pagina siguiente, continuar, guardar y continuar, seguir
`);
/** It sends the form. */
const FINAL = list(`
  submit*, send*, apply, apply now, finish*, complete, complete application, sign up, register, register now, request*, place request, join waitlist, join the waitlist, enter
  absenden, abschicken, senden, einreichen, bewerben, jetzt bewerben, bewerbung absenden, bewerbung einreichen, registrieren, jetzt registrieren, anfrage senden, anfragen, abschliessen, anmelden, eintragen
  envoyer*, soumettre*, postuler, candidater, deposer, terminer, s inscrire, valider, valider et envoyer, demander, inscription
  enviar*, presentar*, solicitar, postular, inscribirse, registrarse, finalizar, terminar
`);
/** What somebody sends to a site, as the site calls it. */
const SENT_THING = list(`
  application, request, enquiry, inquiry, registration, submission, message, booking, reservation, form, details, information, response, answers, rsvp, entry, account
  bewerbung, anfrage, anmeldung, registrierung, nachricht, buchung, reservierung, formular, angaben, einsendung, mitteilung, antrag, antwort, konto, benutzerkonto
  candidature, demande, inscription, message, reservation, formulaire, reponse, compte
  solicitud, inscripcion, mensaje, reserva, formulario, registro, respuesta, candidatura, cuenta
`);
/** What has become of it. `Complete` is no such word: a form that is complete was not sent by that. */
const HAS_IT = list(`
  received, submitted, sent, confirmed, registered, recorded, created
  erhalten, eingegangen, gesendet, abgeschickt, ubermittelt, eingereicht, bestatigt, registriert, erstellt, angelegt
  recu, recue, envoye, envoyee, confirme, confirmee, enregistre, enregistree, transmis, transmise, cree, creee
  recibido, recibida, enviado, enviada, confirmado, confirmada, registrado, registrada, creado, creada
`);
/** Whose it is, before the thing. */
const WHOSE = list(`
  your, the, ihr, ihre, ihren, ihres, ihrer, deine, dein, deinen, die, das, den
  votre, vos, la, le, su, sus, tu, el
`);
/** It is so, or was done. What stands between that and the word for what was done only says how. */
const IS_SO = list(`
  is, are, was, were, has been, have been, s been, has now been, have now been
  ist, sind, wurde, wurden, ist bei uns, sind bei uns
  est, sont, a ete, ont ete, a bien ete, ont bien ete, est bien, a ete bien
  es, ha sido, han sido, fue, fueron, esta
`);
const HOW = list(`
  now, already, successfully, safely, just, erfolgreich, bereits, soeben, hiermit, bien, deja, correctamente, con exito, avec succes
`);
/** The site says of itself that it has it. The thing stands right behind that, and in German before the last word. */
const WE_HAVE = list(`
  we have received, we ve received, we received, we have now received, we have successfully received, we have got, we ve got
  nous avons recu, nous avons bien recu, hemos recibido, hemos recibido correctamente
  se ha recibido, se ha enviado, se ha enviado correctamente, se ha registrado
`);
const WE_HAVE_GERMAN = list(`wir haben`);
const GERMAN_ENDS = list(`erhalten, bekommen`);
/** Behind the thing: what it is for. "Your application for this job has been received". */
const FOR = list(`
  for, to, as, at, with, from, of, number, on, about, fur, als, bei, zu, zur, zum, nummer, nr, vom, von, uber
  pour, en, de, du, au, chez, avec, para, a, con, numero
`);
/** Behind such a word another sentence begins, whose end says nothing of the thing. */
const ELSE = list(
  `and, or, but, that, which, who, und, oder, aber, sondern, et, ou, mais, qui, que, y, o, pero`,
);
/** Behind what was done: it is so only under a condition. */
const ONLY_IF = list(`
  if, when, once, after, unless, until, only, before, wenn, sobald, falls, nachdem, erst, nur
  si, quand, lorsque, des que, apres, seulement, cuando, una vez, despues, solo
`);
/** Of what has not happened yet, or only might. */
const NOT_SURE = list(`
  will, if, when, once, not, no, please, until, before, must, should, can, could, may, would, to be, unless, never, cannot
  wird, werden, wenn, falls, sobald, nicht, kein*, bitte, muss, mussen, soll, sollte, kann, konnen, bevor, bis
  si, quand, lorsque, des que, sera, seront, pas, doit, doivent, veuillez, avant, peut
  cuando, sera, seran, no, debe, deben, por favor, antes, puede, una vez
`);
const THANKS = list(`
  thank you for, thanks for, vielen dank fur, danke fur, merci pour, merci de, gracias por
`);
/** What somebody is thanked for that is a word of doing. It stands right behind the thanks. */
const DONE = list(`
  applying, registering, contacting, subscribing, joining, booking, signing up, getting in touch, reaching out
`);
/** Behind what was sent: the site has sent something itself, such as a code or a message with a link. */
const TO_YOU = list(`to you, to your, an sie, an ihre, an dich, an deine, a vous, a votre, a su, a tu`);
/** Of the person: they are on a list now. It begins its sentence, for of a name or an address the same words mean a no. */
const YOU_ARE = list(`
  you are registered, you re registered, you are now registered, you have been registered, you are signed up, you re signed up, you are on the list, you re on the list, you re on the waitlist, you are on the waitlist
  sie sind registriert, sie sind jetzt registriert, vous etes inscrit, vous etes inscrite
`);
/** What can stand before that. */
const GREETING = list(`
  thank you, thanks, congratulations, great, success, vielen dank, danke, gluckwunsch, merci, felicitations, gracias, felicidades
`);
/** A line that says this and nothing else, whatever the site calls what it got. */
const ALONE = list(`
  successfully submitted, submitted successfully, successfully sent, sent successfully, successfully received
  erfolgreich gesendet, erfolgreich ubermittelt, erfolgreich eingereicht, eingangsbestatigung
  envoye avec succes, enviado correctamente, enviada correctamente, enviado con exito, enviada con exito
`);
/** Somebody is told to do it, so it is not done. The thing stands behind it: "Complete your application". */
const DO_IT = list(`
  complete, finish, submit, send, continue, continue with, confirm, verify, finalize, finalise, resume, start
  schliessen sie, beenden sie, senden sie, vervollstandigen sie, bestatigen sie, reichen sie, setzen sie
  completez, terminez, finalisez, envoyez, soumettez, confirmez, validez, completer, terminer, finaliser, envoyer, soumettre, confirmer, valider
  completa, complete, termine, termina, envie, envia, confirme, confirma, finalice, finaliza, completar, terminar, enviar, confirmar, finalizar
`);
/** What stands on a page that has it and says no: a thank you there proves nothing. */
const NOT_YET = list(`
  not been submitted, not submitted, not been sent, not sent, not yet submitted, not complete, incomplete, could not be*, something went wrong, an error*, error occurred, please try again, try again later, failed, before you submit, please confirm your email to complete, to complete your*
  closed, expired, denied, declined, rejected, refused, no longer, unavailable, not available, timed out, is filled, been filled, already filled, was filled, not accepted, invalid, blocked, forbidden
  nicht gesendet, nicht ubermittelt, nicht eingereicht, noch nicht*, fehler*, fehlgeschlagen, bitte versuchen sie*, erneut versuchen, unvollstandig, ein letzter schritt
  abgelaufen, beendet, abgelehnt, geschlossen, nicht mehr, nicht verfugbar, verweigert, ungultig, bereits besetzt, gesperrt
  pas ete envoye, pas ete envoyee, n a pas ete*, une erreur*, veuillez reessayer, reessayez, echec*, incomplet, incomplete
  expire, expiree, refuse, refusee, ferme, fermee, n est plus, indisponible, recommencer, pourvu, invalide, bloque, bloquee
  no se ha enviado, no ha sido*, no se pudo*, un error*, intentalo de nuevo, intentelo de nuevo, fallo, incompleto, incompleta
  caducado, caducada, denegado, denegada, rechazado, rechazada, cerrado, cerrada, ya no, no disponible, agotado, cubierta, bloqueado
`);
/**
 * On a page that comes after another one: the one before was not taken. The list above is for the end of a form, and too
 * wide here, for a page that asks to look at everything "before you submit" is a good next page.
 */
const WENT_WRONG = list(`
  something went wrong, went wrong, error occurred, error has occurred, please try again, try again later, could not be saved, could not be sent, could not be processed, not been saved, session expired, session has expired, timed out
  fehler aufgetreten, schiefgelaufen, schief gegangen, bitte versuchen sie*, erneut versuchen, nicht gespeichert, sitzung abgelaufen, sitzung ist abgelaufen
  une erreur*, veuillez reessayer, reessayez, session a expire, session expiree
  un error*, ha ocurrido un*, intentalo de nuevo, intentelo de nuevo, sesion ha caducado, sesion ha expirado, sesion caducada
`);
/** A box that agrees to something. */
const TERMS = list(`
  agree*, i agree, accept*, i accept, terms*, conditions, privacy*, consent*, i confirm, i certify, declaration, policy, policies, acknowledge*, i have read
  stimme zu, zustimm*, akzeptier*, agb, nutzungsbedingungen, datenschutz*, einwillig*, einverstanden, gelesen, bedingungen, teilnahmebedingungen, bestatige*
  accepte*, conditions*, confidentialite, consens*, j ai lu, certifie, reglement, politique de*
  acepto*, aceptar, terminos*, condiciones, privacidad, consiento, consentimiento, he leido, politica*
`);
/** A box that brings mail, calls or partners. */
const OPT_IN = list(`
  newsletter*, marketing, promotion*, offers, updates, keep me posted, keep me informed, subscribe*, partners, third parties, news, notify me, contact me about, mailing list, special offers
  angebote, neuigkeiten, werbung, werbe*, informiert bleiben, partner*, abonnier*, mailingliste, aktionen
  actualites, offres, partenaires, publicit*, informations commerciales, abonner, abonne*
  novedades, ofertas, socios, publicidad, boletin*, promocion*, suscrib*
`);
/** A password here is for a new account. */
const WANTS_ACCOUNT = list(`
  create an account, create account, create a password, choose a password, konto erstellen, konto anlegen, passwort wahlen, creer un compte, choisissez un mot de passe, crear una cuenta, crear cuenta, elige una contrasena
`);
/** The first line of a list, where nothing is chosen yet. */
const NO_CHOICE = list(`
  please choose*, choose*, please select*, select*, pick one, none selected, no selection
  bitte wahlen*, bitte auswahlen*, auswahlen, wahlen sie*, keine auswahl
  choisir*, choisissez*, veuillez choisir*, selectionner*, selectionnez*
  elige*, elija*, seleccione*, selecciona*, seleccionar
`);

const says =
  (phrases: readonly (readonly string[])[]) =>
  (text: string): boolean => {
    const words = plainWords(text);
    return words !== null && holds(phrases, words);
  };
export const isStepWord = (label: string): boolean => {
  const words = plainWords(label);
  return words !== null && isWhole(STEP, words);
};
export const isFinalWord = says(FINAL);
export const isTermsLabel = says(TERMS);
export const isOptInLabel = says(OPT_IN);
export const isNoChoice = (text: string): boolean => {
  const words = plainWords(text) ?? [];
  return words.length === 0 || NO_CHOICE.some((p) => at(p, words, 0));
};
export const wantsAccount = says(WANTS_ACCOUNT);
/** Words that something is missing or went wrong. Beside them no word of receipt counts. */
export const saysFailed = says(NOT_YET);
export const saysWentWrong = says(WENT_WRONG);

type Words = readonly string[];
/** How many words of the sentence one of these takes from here on, the longest first. Zero: none stands here. */
const takes = (phrases: readonly Words[], words: Words, from: number): number =>
  Math.max(0, ...phrases.filter((p) => at(p, words, from)).map((p) => p.length));
/**
 * Behind the thing that was sent, when it stands here with whose it is and at most one word of its own: "your job
 * application". Null: it does not. A message that is nobody's is often one that the site has sent.
 */
function afterThing(words: Words, from: number): number | null {
  const whose = takes(WHOSE, words, from);
  if (whose === 0) return null;
  for (const i of [from + whose, from + whose + 1]) {
    const n = takes(SENT_THING, words, i);
    if (n > 0) return i + n;
  }
  return null;
}
/** So many words can say what it was for: "your application for this job at Larkwing has been received". */
const LONGEST_FOR = 8;

/** "Your application for this job has been received": what was sent, and right behind it that it is there. */
function saysItIsThere(words: Words, from: number): boolean {
  // "Application received" begins its sentence with the thing itself.
  const bare = from === 0 ? takes(SENT_THING, words, 0) : 0;
  const thing = bare > 0 ? bare : afterThing(words, from);
  if (thing === null) return false;
  let i = thing;
  if (takes(FOR, words, i) > 0)
    while (i < words.length && i - thing <= LONGEST_FOR && takes(IS_SO, words, i) === 0) i += 1;
  const between = words.slice(thing, i);
  if (holds(ELSE, between) || holds(NOT_SURE, between)) return false;
  const so = takes(IS_SO, words, i);
  i += so;
  while (takes(HOW, words, i) > 0) i += takes(HOW, words, i);
  const has = takes(HAS_IT, words, i);
  if (has === 0) return false;
  i += has;
  // Without "is" it is a line of its own. In a longer one it can be "an application received after May".
  if (so === 0) return from === 0 && i + takes(HOW, words, i) === words.length;
  return takes(ONLY_IF, words, i) === 0 && takes(TO_YOU, words, i) === 0;
}
/** "Thank you for your application", and not for a visit or for an interest in one. */
const thanksForIt = (words: Words, i: number): boolean => {
  const n = takes(THANKS, words, i);
  return n > 0 && (takes(DONE, words, i + n) > 0 || afterThing(words, i + n) !== null);
};
const saysTheyHaveIt = (words: Words, i: number): boolean => {
  const n = takes(WE_HAVE, words, i);
  if (n > 0) return afterThing(words, i + n) !== null;
  const german = takes(WE_HAVE_GERMAN, words, i);
  const thing = german === 0 ? null : afterThing(words, i + german);
  return thing !== null && [0, 1, 2].some((k) => takes(GERMAN_ENDS, words, thing + k) > 0);
};
/** One sentence of a site that has what was sent to it. Only these ways to say it count, and nothing that comes near them. */
function isReceipt(words: Words): boolean {
  if (isWhole(ALONE, words)) return true;
  const greeted = takes(GREETING, words, 0);
  if (takes(YOU_ARE, words, 0) > 0 || (greeted > 0 && takes(YOU_ARE, words, greeted) > 0)) return true;
  return words.some(
    (_, i) =>
      (thanksForIt(words, i) || saysTheyHaveIt(words, i) || saysItIsThere(words, i)) &&
      !holds(NOT_SURE, words.slice(0, i)),
  );
}
const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+/);
/** The site says in one sentence that what was sent to it is there. Words of failure anywhere beside it take that back. */
export const saysReceived = (text: string): boolean =>
  !saysFailed(text) &&
  // Whoever asks does not say it.
  sentencesOf(text).some((s) => !s.trim().endsWith('?') && isReceipt(plainWords(s) ?? []));
/** The page tells somebody to send it, to go on with it or to end it, so it is not there yet. */
export const saysToDo = (text: string): boolean =>
  sentencesOf(text).some((s) => {
    const words = plainWords(s) ?? [];
    return words.some((_, i) => {
      const n = takes(DO_IT, words, i);
      return n > 0 && (words[i + n] === 'it' || afterThing(words, i + n) !== null);
    });
  });

/**
 * What follows a word for a number of a case: letters and digits, with at least three digits. A word without any is passed
 * over, for in "your application. Reference number: 4711" the number belongs to the second word.
 */
const REFERENCE =
  /(?:\b(?:reference|ref|confirmation|application|booking|reservation|request|case|ticket|order|submission|tracking)(?:\s+(?:number|no|nr|id|code))?|\b(?:referenz|vorgangs|bestatigungs|bestätigungs|bewerbungs|buchungs|reservierungs|antrags|auftrags)(?:nummer|nr|code)|\breferenz|\b(?:numero|numéro|número)\s+de\s+(?:reference|référence|dossier|confirmation|referencia|solicitud|confirmacion|confirmación|reserva)|\b(?:référence|referencia))\s*(?:(?:is|ist|est|es|lautet)\s*)?[:#.]?\s*#?\s*((?=[A-Z/_-]*\d)[A-Z0-9][A-Z0-9/_-]{3,39})\b/giu;
/** The number that the site gave, when it gave one. */
export function referenceIn(text: string): string | null {
  for (const m of text.matchAll(REFERENCE)) {
    const code = m[1] ?? '';
    if ((code.match(/\d/g)?.length ?? 0) >= 3 && !/^(?:19|20)\d\d$/.test(code)) return code;
  }
  return null;
}

/** "Step 2 of 4", "2/4", "Schritt 2 von 4". Null: the text does not say that and how much follows. */
export function stepIn(text: string): { at: number; of: number } | null {
  const m = /(\d{1,2})\s*(?:of|von|de|sur|\/)\s*(\d{1,2})\b/iu.exec(text);
  const [at, of] = [Number(m?.[1]), Number(m?.[2])];
  return m !== null && at >= 1 && of <= 20 && at <= of ? { at, of } : null;
}

const STEP_SAID =
  /(?<![\p{L}\p{N}])(?:step|page|schritt|seite|[ée]tape|paso|p[áa]gina)\s+(\d{1,2}\s*(?:of|von|de|sur|\/)\s*\d{1,2})(?![\p{L}\p{N}])/giu;
/** The step that the words of a page name, with the word for it. Two different ones say nothing. */
export function stepSaid(text: string): { at: number; of: number } | null {
  const all = [...text.matchAll(STEP_SAID)].flatMap((m) => stepIn(m[1] ?? '') ?? []);
  const [first] = all;
  return first !== undefined && all.every((x) => x.at === first.at && x.of === first.of) ? first : null;
}
