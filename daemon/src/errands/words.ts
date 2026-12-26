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
/** The site says that it has it. */
const RECEIPT = list(`
  thank you for*, thanks for*, thank you, we have received, we received, has been received, have been received, was received, successfully submitted, submitted successfully, has been submitted, has been sent, was sent
  application received, request received, submission received, message received, message sent, registration complete, registration confirmed, you are registered, you re registered, you are on the list, you re on the list, booking confirmed, reservation confirmed, is confirmed
  vielen dank*, danke fur*, haben wir erhalten, wir haben ihre*, wir haben deine*, erfolgreich gesendet, erfolgreich ubermittelt, erfolgreich eingereicht, wurde gesendet, wurde ubermittelt, wurde eingereicht, ist eingegangen, eingangsbestatigung, reservierung bestatigt, buchung bestatigt, ist bestatigt
  merci pour*, merci de*, nous avons bien recu, nous avons recu, a bien ete envoye, a bien ete envoyee, a ete envoye, a ete envoyee, a bien ete recu, a bien ete recue, reservation confirmee, est confirmee, inscription confirmee
  gracias por*, hemos recibido, se ha enviado, ha sido enviado, ha sido enviada, enviado correctamente, enviada correctamente, ha sido recibida, ha sido recibido, reserva confirmada, esta confirmada, registro completado
`);
/** What stands on a page that has it and says no: a thank you there proves nothing. */
const NOT_YET = list(`
  not been submitted, not submitted, not been sent, not sent, not yet submitted, not complete, incomplete, could not be*, something went wrong, an error*, error occurred, please try again, try again later, failed, before you submit, please confirm your email to complete, to complete your*
  nicht gesendet, nicht ubermittelt, nicht eingereicht, noch nicht*, fehler*, fehlgeschlagen, bitte versuchen sie*, erneut versuchen, unvollstandig, ein letzter schritt
  pas ete envoye, pas ete envoyee, n a pas ete*, une erreur*, veuillez reessayer, reessayez, echec*, incomplet, incomplete
  no se ha enviado, no ha sido*, no se pudo*, un error*, intentalo de nuevo, intentelo de nuevo, fallo, incompleto, incompleta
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
export const saysReceived = (text: string): boolean => says(RECEIPT)(text) && !saysFailed(text);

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
