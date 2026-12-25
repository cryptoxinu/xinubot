import type { RawAsk } from './page/in-page.ts';
import { at, holds, isWhole, list, plainWords } from './write-words.ts';

/** The reviewed lists for what only looks something up (R-540), in English, German, French and Spanish. */

/** One step further, wherever that leads. The whole name. */
const STEP_ON = list(`
  next, continue, go on, next step, continue to next step, continue to results, next page, forward
  weiter, fortfahren, nachster schritt, nachste seite, weiter zu den ergebnissen
  suivant, suivante, continuer, etape suivante, page suivante, poursuivre
  siguiente, continuar, siguiente paso, pagina siguiente, seguir
`);
/** More of the same list. The whole name, numbers aside. */
const MORE = list(`
  show more, load more, see more, view more, more, more results, show more results, load more results, see more results, view more results, more flights, show more flights, more hotels, show more hotels, more options, more offers, show all, see all, view all, previous, previous page, back, back to results
  mehr anzeigen, mehr laden, mehr, mehr ergebnisse, weitere ergebnisse, weitere ergebnisse anzeigen, mehr ergebnisse anzeigen, weitere anzeigen, alle anzeigen, weitere fluge, weitere angebote, zuruck, vorherige seite
  afficher plus, voir plus, charger plus, plus de resultats, voir plus de resultats, afficher plus de resultats, tout afficher, voir tout, precedent, page precedente, retour
  mostrar mas, ver mas, cargar mas, mas resultados, ver mas resultados, mostrar mas resultados, ver todo, ver todos, anterior, pagina anterior, volver
`);
/** The order of a list. The name begins so. */
const SORT = list(`
  sort, sort by, sorted by, cheapest first, lowest price first, price low to high, price high to low, sortier*, nach preis sortieren, trier, tri par, classer par, ordenar, ordenar por
`);
/** Narrower or wider. The name begins so, or is it. */
const FILTER = list(`
  filter*, all filters, more filters, apply filters, clear filters, clear all, reset, reset filters, show filters, hide filters, refine
  alle filter, filter anwenden, filter zurucksetzen, zurucksetzen, eingrenzen
  filtre*, filtrer, tous les filtres, appliquer les filtres, effacer les filtres, reinitialiser, affiner
  filtro*, filtrar, todos los filtros, aplicar filtros, borrar filtros, restablecer
`);
/** What one may want of a result. Such a choice has the name that it is, and changes nothing but the list. */
const WISH = list(`
  nonstop, nonstop only, non stop, non stop only, non stop flights, direct, direct only, direct flights, direct flights only, 1 stop, one stop, 2 stops, 1 stop or fewer, up to 1 stop, 2 stops or fewer, any number of stops, all stops
  free cancellation, free cancellation only, refundable, refundable only, breakfast included, carry on included, checked bag included, use miles, use points, show prices in points, show price in miles, flexible dates, my dates are flexible, include nearby airports, nearby airports, add nearby airports
  nur direktfluge, direktflug, direktfluge, ohne zwischenstopp, nonstop fluge, 1 stopp, max 1 stopp, 1 zwischenstopp, kostenlose stornierung, fruhstuck inbegriffen, flexible daten, flughafen in der nahe
  vols directs, vol direct, direct uniquement, sans escale, 1 escale, 1 escale maximum, annulation gratuite, petit dejeuner inclus, dates flexibles, aeroports a proximite
  solo directos, vuelos directos, sin escalas, 1 escala, hasta 1 escala, cancelacion gratuita, desayuno incluido, fechas flexibles, usar millas, aeropuertos cercanos
`);
/** To look at one of what was found, or to take it to the next page. The name begins so. */
const TAKE = list(`
  select, choose, pick, view, see, details, show details, flight details, view details, price details, view deal, see deal, see rooms, view rooms, view prices, see prices
  auswahlen, wahlen, wahle, ansehen, details, details anzeigen, zum angebot, angebot ansehen, zimmer ansehen, preise ansehen, flug auswahlen, flug wahlen
  selectionner, choisir, voir, details, voir l offre, voir les details, voir les prix, voir les chambres
  seleccionar, elegir, escoger, ver, detalles, ver oferta, ver detalles, ver precios, ver habitaciones
`);
/** What is chosen there is an agreement or a setting, and no result. */
const NO_RESULT = list(`
  plan, plans, membership*, subscription*, package plan, tier, trial, default, primary, winner, account, accounts, card, cards, address*, payment*, password*, all, insurance, protection, seat*, bag, bags, file, files, photo*
  tarifwechsel, abo, abos, abonnement*, mitglied*, standard, konto, karte, adresse*, versicherung, sitzplatz*, datei*, forfait, formule, adhesion, compte, carte, assurance, siege*, fichier*
  suscripcion*, membresia, cuenta, tarjeta, direccion*, seguro, asiento*, archivo*
`);
/** With a code and nothing else beside it. The name says of what. */
const TAKE_CODE = list(`
  apply code, apply promo code, apply discount, apply discount code, apply coupon, apply corporate code, apply company code, use code, add code, code anwenden, code einlosen, gutschein anwenden, firmencode anwenden
  appliquer le code, utiliser le code, aplicar codigo, usar codigo
`);
/** The same, where a form holds a code and no other text. */
const APPLY = list(`apply, ok, go, use, add, anwenden, ubernehmen, appliquer, valider, aplicar`);
const CODE = list(`
  code, codes, promo*, coupon*, voucher*, discount*, corporate id, company id, rate code, contract number, awd, cdp, bcd
  gutschein*, rabatt*, aktionscode, firmencode, firmennummer, bon de reduction, code promo, remise, cupon*, codigo*, descuento*
`);
/** To end what one chooses in a calendar or a menu. The whole name. */
const PICKED = list(`
  done, ok, okay, apply, close, set, set dates, apply dates, confirm dates, select dates, confirm
  fertig, ubernehmen, anwenden, schliessen, bestatigen, daten ubernehmen, auswahl ubernehmen
  termine, terminer, appliquer, fermer, valider, confirmer, listo, hecho, aplicar, cerrar, aceptar, confirmar
`);

/** An act on something that has come to stay, in the address to which a form is sent. */
const ACTS = list(`
  comment*, message*, review*, rating*, reply, replies, post, posts, publish, send, contact, feedback, tickets, apply, application*, register, signup, sign up, subscribe*, unsubscribe*, newsletter, join, follow, like, vote, delete, remove, cancel, confirm, accept, agree, submit
  pay, payment*, payments, buy, purchase*, checkout, order, orders, placeorder, donate, transfer, withdraw, charge, invoice, account, profile, settings, preferences, address*, upload*
  kommentar*, nachricht*, bewertung*, senden, kontakt, bestell*, kasse, zahlung*, kaufen, konto, adresse*, anmelden, abmelden, loschen
  commentaire*, avis, envoyer, commande*, paiement*, achat*, compte, comentario*, mensaje*, enviar, pedido*, pago*, compra*, cuenta
`);

/** Words by which a page says that the next press binds the owner or costs something. */
const COMMITS = list(`
  by continuing you agree, by clicking continue you, by clicking continue i, by clicking next you, by proceeding you agree, by selecting continue you, by pressing continue you, i agree to, you will be charged, will be charged, we will charge, your card will be, card ending, ending in, saved card, card on file, stored card, default payment, payment method, one click, 1 click
  place your order, order total, total due, amount due, due now, due today, pay now, complete your purchase, complete purchase, complete your order, review your order, order summary, your purchase, final step, your subscription, renews automatically, free trial, billed monthly, billed annually
  mit weiter stimmen, mit klick auf weiter, mit einem klick auf weiter, wird belastet, wird abgebucht, karte endet auf, gespeicherte karte, hinterlegte karte, zahlungsmethode, zahlungsart, gesamtbetrag, jetzt fallig, zahlungspflichtig*, bestellubersicht, ihre bestellung, kauf abschliessen, verlangert sich automatisch, probeabo, monatlich abgerechnet
  en continuant vous acceptez, en cliquant sur continuer, en cliquant sur suivant, sera debite*, carte enregistree, carte se terminant, moyen de paiement, montant du, a payer maintenant, votre commande, recapitulatif de commande, finaliser l achat, renouvellement automatique, essai gratuit
  al continuar aceptas, al continuar acepta, al hacer clic en continuar, se cobrara, tarjeta guardada, tarjeta terminada en, metodo de pago, importe total a pagar, a pagar ahora, tu pedido, su pedido, resumen del pedido, finalizar compra, se renueva automaticamente, prueba gratuita
`);
/** Where the owner is signed in, a sum beside "Continue" may be one that is taken from what the site holds of them. */
const SUMS = list(`
  total, subtotal, summary, basket, cart, bag, trip summary, your trip, balance after, remaining balance
  gesamt, gesamtsumme, zwischensumme, summe, warenkorb, zusammenfassung, ihre reise, restguthaben
  total, sous total, panier, recapitulatif, votre voyage, solde restant, total, carrito, cesta, resumen, tu viaje, saldo restante
`);

/** A place, a day or something to look for, although another word of the label could mean the owner. */
const OF_SEARCH = list(`
  airport*, zip code, zip, postcode, postal code, area code, postleitzahl, plz, code postal, codigo postal, city, cities, destination*, hotel*, where, from where, going to, leaving from, pick up, pickup, drop off, location, station, landmark, keyword*, search*, filter*, region, country, neighborhood, property
  flughafen, stadt, ziel, reiseziel, wohin, woher, ort, region, abholort, ruckgabeort, bahnhof, suche*, stichwort
  aeroport, ville, destination, ou, lieu, gare, region, recherche*, aeropuerto, ciudad, destino, donde, lugar, estacion, buscar, busqueda
`);
const OF_OWNER = list(
  `your, my, home, billing, shipping, mailing, postal, street, contact, ihre, meine, rechnungs*, liefer*, strasse, votre, mon, ma, domicile, rue, facturation, tu, su, mi, calle, casa, facturacion`,
);
/** Who somebody is, where they live and how they are reached. */
const CONTACT = list(`
  address*, street, phone*, telephone*, tel, mobile, mobile number, cell, cellphone, fax, date of birth, birth date, birthdate, birthday, dob, born, passport*, id number, identity*, national id, social security, ssn, tax id, driver s license, driver license, license number, known traveler number, redress number, nationality, gender, emergency contact
  first name, firstname, last name, lastname, full name, fullname, surname, family name, middle name, given name, your name, name on card, passenger name, traveler name, traveller name, guest name, driver name, contact name, name of the passenger
  adresse*, anschrift, strasse, hausnummer, telefon*, handy*, mobilnummer, rufnummer, geburtsdatum, geburtstag, reisepass*, passnummer, ausweis*, personalausweis*, fuhrerschein*, staatsangehorigkeit, vorname, nachname, familienname, ihr name, name des reisenden, vollstandiger name
  rue, telephone*, portable, date de naissance, passeport*, piece d identite, numero de securite sociale, permis de conduire, nationalite, prenom*, nom, nom de famille, votre nom, nom complet, nom du passager
  direccion*, calle, telefono*, movil, celular, fecha de nacimiento, pasaporte*, dni, nie, documento de identidad, carne de conducir, nacionalidad, nombre, nombres, apellido*, nombre completo, nombre del pasajero
`);
/** Alone it is somebody's. "Name of the hotel" is not. */
const NAME_ALONE = list(`name, names`);
const MAIL = list(`e mail*, email*, mail, mail address, courriel, correo, correo electronico`);
const CONTACT_TOKEN =
  /(?:^|\s)(?:name|honorific-prefix|given-name|additional-name|family-name|nickname|username|street-address|address-line\d|postal-code|tel(?:-[\w-]+)?|bday(?:-[\w-]+)?|sex|cc-[\w-]+)(?:\s|$)/;
/** Long text is written to somebody. */
const LONG = list(`
  comment*, message*, review*, feedback, question*, note, notes, remark*, special request*, bio, about you, description, cover letter
  kommentar*, nachricht*, bewertung*, frage*, bemerkung*, anmerkung*, wunsche, beschreibung
  commentaire*, avis, remarque*, demande*, description, comentario*, mensaje*, opinion*, pregunta*, observaciones, descripcion
`);

const namesIn = (words: readonly string[]): string[][] =>
  words
    .join(' ')
    .split(' | ')
    .map((n) => n.split(' '));
const isNumber = (w: string): boolean => /^\d+$/.test(w);
const begins = (phrases: readonly (readonly string[])[], n: readonly string[]): boolean =>
  phrases.some((p) => at(p, n, 0));
/** In German the verb comes last: "Flug auswählen". */
const beginsOrEnds = (phrases: readonly (readonly string[])[], n: readonly string[]): boolean =>
  begins(phrases, n) || phrases.some((p) => n.length > p.length && at(p, n, n.length - p.length));
/** Whether each thing that a control is called by fits. */
const each =
  (fits: (name: readonly string[]) => boolean) =>
  (words: readonly string[]): boolean =>
    words.length > 0 && namesIn(words).every(fits);

export const isStepOn = each((n) => isWhole(STEP_ON, n));
export const isMore = each((n) => {
  const plain = n.filter((w) => !isNumber(w));
  return isWhole(MORE, plain);
});
export const isSort = each((n) => begins(SORT, n));
export const isFilter = each((n) => begins(FILTER, n) || isWhole(FILTER, n));
/** "Non-stop only (12)": the number of what is left says nothing of what it does. */
export const isWish = each((n) => {
  const last = n.at(-1) ?? '';
  return isWhole(WISH, n) || (isNumber(last) && isWhole(WISH, n.slice(0, -1)));
});
export const isTake = each((n) => n.length <= 12 && beginsOrEnds(TAKE, n) && !holds(NO_RESULT, n));
export const isPicked = each((n) => isWhole(PICKED, n));
export const isTakingThisCode = each((n) => isWhole(TAKE_CODE, n));
export const isApplying = each((n) => isWhole(APPLY, n));

/** Whether the address to which a form is sent names something that stays. */
export function actsByPath(path: string): boolean {
  let plain: string[] | null;
  try {
    plain = plainWords(decodeURIComponent(path).replaceAll(/([a-z])([A-Z])/g, '$1 $2'));
  } catch {
    return true;
  }
  return plain === null || holds(ACTS, plain);
}
/** What of a list a text holds, as far as it is needed to say why. */
const found = (phrases: readonly (readonly string[])[], text: string): string[] => {
  const words = plainWords(text);
  if (words === null) return ['unreadable'];
  return phrases.filter((p) => words.some((_, i) => at(p, words, i))).map((p) => p.join(' '));
};
export const commitsIn = (text: string): string[] => found(COMMITS, text);
export const sumsIn = (text: string): string[] => found(SUMS, text);

export type AskKind = 'contact' | 'mail' | 'long' | 'file' | 'code' | 'plain';
/** What a field is for, by all that the page calls it. A doubt makes it the owner's. */
export function kindOf(a: Pick<RawAsk, 'label' | 'own' | 'token' | 'type'>): AskKind {
  const type = a.type.toLowerCase();
  if (type === 'file') return 'file';
  if (type === 'email') return 'mail';
  if (type === 'tel' || CONTACT_TOKEN.test(a.token.toLowerCase())) return 'contact';
  if (/(?:^|\s)email(?:\s|$)/.test(a.token.toLowerCase())) return 'mail';
  // `firstName` and `first_name` in single words.
  const split = (s: string): string[] | null =>
    plainWords(s.replaceAll(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' '));
  const [label, own] = [split(a.label), split(a.own)];
  if (label === null || own === null) return 'contact';
  if (holds(OF_OWNER, label) && holds(CONTACT, label)) return 'contact';
  if (holds(MAIL, label) || (label.length === 0 && holds(MAIL, own))) return 'mail';
  // "Address, airport or city" asks for a place.
  if (holds(OF_SEARCH, label)) return 'plain';
  if (holds(CONTACT, label) || isWhole(NAME_ALONE, label)) return 'contact';
  if (type === 'textarea' || holds(LONG, label) || holds(LONG, own)) return 'long';
  if (holds(CODE, label)) return 'code';
  // What the site calls it for itself counts where a person is told nothing better.
  if (label.length === 0 && (holds(CONTACT, own) || isWhole(NAME_ALONE, own))) return 'contact';
  return 'plain';
}
