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
  application, request, enquiry, inquiry, registration, submission, message, booking, reservation, form, details, information, response, answers, rsvp, entry
  bewerbung, anfrage, anmeldung, registrierung, nachricht, buchung, reservierung, formular, angaben, einsendung, mitteilung, antrag, antwort
  candidature, demande, inscription, message, reservation, formulaire, reponse
  solicitud, inscripcion, mensaje, reserva, formulario, registro, respuesta, candidatura
`);
/** What has become of it. */
const HAS_IT = list(`
  received, submitted, sent, confirmed, complete, completed, successful, successfully
  erhalten, eingegangen, gesendet, abgeschickt, ubermittelt, eingereicht, bestatigt, erfolgreich
  recu, recue, envoye, envoyee, confirme, confirmee, enregistre, enregistree, transmis, transmise
  recibido, recibida, enviado, enviada, confirmado, confirmada, registrada, completado, completada
`);
/** Of what has not happened yet, or only might. */
const NOT_SURE = list(`
  will, if, when, once, not, no, please, until, before, must, should, can, could, may, would, to be, unless, never, cannot
  wird, werden, wenn, falls, sobald, nicht, kein*, bitte, muss, mussen, soll, sollte, kann, konnen, bevor, bis
  si, quand, lorsque, des que, sera, seront, pas, doit, doivent, veuillez, avant, peut
  cuando, sera, seran, no, debe, deben, por favor, antes, puede, una vez
`);
const THANKS = list(`
  thank you for, thanks for, vielen dank fur, danke fur, merci pour, merci de votre, gracias por
`);
/** What somebody is thanked for that is a word of doing. */
const DONE = list(`
  applying, registering, contacting, subscribing, joining, booking, signing up, getting in touch, reaching out
`);
/** Whole sentences of a site that has it, whatever it calls what it got. */
const RECEIPT = list(`
  successfully submitted, submitted successfully, successfully sent, sent successfully, you are registered, you re registered, you have been registered, you are signed up, you re signed up, you are on the list, you re on the list, you re on the waitlist, you are on the waitlist
  erfolgreich gesendet, erfolgreich ubermittelt, erfolgreich eingereicht, sie sind angemeldet, sie sind registriert, eingangsbestatigung
  vous etes inscrit, vous etes inscrite, envoye avec succes
  enviado correctamente, enviada correctamente, enviado con exito, enviada con exito, esta registrado, esta registrada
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

type Words = readonly string[];
/** Where one of these stands in the sentence, by its first word. */
const placesOf = (phrases: readonly Words[], words: Words): number[] =>
  words.flatMap((_, i) => (phrases.some((p) => at(p, words, i)) ? [i] : []));
/** So many words can stand between a thing and what became of it: "your application for this job has been received". */
const NEAR = 6;
/** So many between the thanks and what they are for: "thank you for your job application". */
const NEXT = 3;
function isReceipt(words: Words): boolean {
  // They thank for what they have, and never for a visit or for an interest.
  const isThanks = THANKS.some((p) =>
    placesOf([p], words).some((i) => {
      const from = i + p.length;
      return placesOf([...SENT_THING, ...DONE], words).some((k) => k >= from && k < from + NEXT);
    }),
  );
  if (isThanks) return true;
  const isSure = (upTo: number): boolean => placesOf(NOT_SURE, words.slice(0, upTo)).length === 0;
  if (placesOf(RECEIPT, words).some(isSure)) return true;
  const things = placesOf(SENT_THING, words);
  return placesOf(HAS_IT, words).some(
    (i) => isSure(Math.max(i, ...things)) && things.some((k) => Math.abs(k - i) <= NEAR),
  );
}
/** The site says in one sentence that what was sent to it is there. Words of failure anywhere beside it take that back. */
export const saysReceived = (text: string): boolean =>
  !saysFailed(text) && text.split(/[.!?\n]+/).some((s) => isReceipt(plainWords(s) ?? []));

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
