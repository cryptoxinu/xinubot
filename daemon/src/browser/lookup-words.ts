import type { RawAsk } from './page/in-page.ts';
import { isOfCalendar } from './dialog-words.ts';
import { at, holds, isCount, isStepper, isWhole, list, plainWords } from './write-words.ts';

/** The reviewed lists for what only looks something up (R-540), in English, German, French and Spanish. */

const words = (text: string): ReadonlySet<string> => new Set(list(text).flat());

/**
 * How a search is called. The name begins so, and in German, where the verb comes last, it may end so. A name that holds
 * a word of doing is none (`lookup.ts`).
 */
const SEARCH = list(`
  search*, find, find a, find flights, find hotels, find cars, find rooms, find trains, look up, lookup, compare*, check availability, check prices, get quotes
  such*, finde, finden, vergleich*, verfugbarkeit prufen, preise prufen
  rechercher, recherche*, chercher, cherche, trouver, trouvez, comparer, verifier la disponibilite
  buscar, busca, busqueda, encontrar, comparar, comprobar disponibilidad
`);
const SEARCH_LAST = list(`suchen, finden, vergleichen`);
/** The whole name, and it holds a word of doing that is said of the search alone. */
const SEARCH_ANEW = list(`
  update results, update search, refresh results, edit search, modify search, change search, new search, start search, swap origin and destination, switch origin and destination
  ergebnisse aktualisieren, suche andern, suche anpassen, neue suche, suche starten, start und ziel tauschen
  actualiser les resultats, modifier la recherche, nouvelle recherche, lancer la recherche, actualizar resultados, modificar busqueda, modificar la busqueda, nueva busqueda
`);
/** One step further, wherever that leads. The whole name. */
const STEP_ON = list(`
  next, continue, go on, next step, continue to next step, continue to results
  weiter, fortfahren, nachster schritt, weiter zu den ergebnissen
  suivant, suivante, continuer, etape suivante, poursuivre
  siguiente, continuar, siguiente paso
`);
/** More of the same list. The whole name, numbers aside. */
const MORE = list(`
  show more, load more, see more, view more, more, more results, show more results, load more results, see more results, view more results, more flights, show more flights, more hotels, show more hotels, more options, more offers, show all, see all, view all, previous, previous page, next page, back, back to results
  earlier, later, earlier trains, later trains, earlier flights, later flights, earlier connections, later connections
  mehr anzeigen, mehr laden, mehr, mehr ergebnisse, weitere ergebnisse, weitere ergebnisse anzeigen, mehr ergebnisse anzeigen, weitere anzeigen, alle anzeigen, weitere fluge, weitere angebote, zuruck, vorherige seite, nachste seite, fruher, spater, fruhere verbindungen, spatere verbindungen, fruhere fluge, spatere fluge
  afficher plus, voir plus, charger plus, plus de resultats, voir plus de resultats, afficher plus de resultats, tout afficher, voir tout, precedent, page precedente, page suivante, retour, plus tot, plus tard, trains precedents, trains suivants, vols suivants
  mostrar mas, ver mas, cargar mas, mas resultados, ver mas resultados, mostrar mas resultados, ver todo, ver todos, anterior, pagina anterior, pagina siguiente, volver, mas temprano, mas tarde, trenes anteriores, trenes siguientes
`);
/** The order of a list. The name begins so. */
const SORT = list(`
  sort, sort by, sorted by, cheapest first, lowest price first, price low to high, price high to low, sortier*, nach preis sortieren, trier, tri par, classer par, ordenar, ordenar por
`);
/** Narrower or wider. The name begins so. */
const FILTER = list(`
  filter*, refine, eingrenzen, filtre*, filtrer, affiner, filtro*, filtrar
`);
/** "Filter messages from them" makes a rule in somebody's mail, so on a signed-in site the name says by what, or no more. */
const FILTER_ALONE = list(
  `filter, filters, filtern, refine, eingrenzen, filtre, filtres, filtrer, affiner, filtro, filtros, filtrar`,
);
const FILTER_BY = list(`filter by, filter results, filtern nach, filtrer par, filtrar por`);
/** The same with a word that alone would do something. The whole name: "Clear all" may be all of the owner's messages. */
const FILTERS_WHOLE = list(`
  all filters, more filters, apply filters, apply filter, clear filters, clear filter, clear all filters, reset filters, reset filter, reset all filters, remove filters, remove all filters, show filters, hide filters
  alle filter, filter anwenden, filter zurucksetzen, alle filter zurucksetzen, filter loschen, alle filter loschen, filter leeren
  tous les filtres, appliquer les filtres, effacer les filtres, effacer tous les filtres, reinitialiser les filtres, supprimer les filtres
  todos los filtros, aplicar filtros, borrar filtros, borrar todos los filtros, restablecer filtros, quitar filtros
`);
/** Of what they are said has to be known from where they stand. */
const CLEARS = list(`
  clear, clear all, reset, swap, zurucksetzen, alles zurucksetzen, alle loschen, reinitialiser, tout effacer, effacer, restablecer, borrar todo, borrar
`);
/** What one may want of a result. Such a choice has the name that it is, and changes nothing but the list. */
const WISH = list(`
  nonstop, nonstop only, non stop, non stop only, non stop flights, direct only, direct flights, direct flights only, 1 stop, one stop, 2 stops, 1 stop or fewer, up to 1 stop, 2 stops or fewer, any number of stops, all stops
  free cancellation, free cancellation only, refundable, refundable only, breakfast included, carry on included, checked bag included, use miles, use points, show prices in points, show price in miles, flexible dates, my dates are flexible, include nearby airports, nearby airports, add nearby airports
  nur direktfluge, direktflug, direktfluge, ohne zwischenstopp, nonstop fluge, 1 stopp, max 1 stopp, 1 zwischenstopp, kostenlose stornierung, fruhstuck inbegriffen, flexible daten, flughafen in der nahe
  vols directs, vol direct, direct uniquement, sans escale, 1 escale, 1 escale maximum, annulation gratuite, petit dejeuner inclus, dates flexibles, aeroports a proximite
  solo directos, vuelos directos, sin escalas, 1 escala, hasta 1 escala, cancelacion gratuita, desayuno incluido, fechas flexibles, usar millas, aeropuertos cercanos
  cheapest, fastest, best flights, lowest price, highest price, price low to high, price high to low, departure time, arrival time
  gunstigste, schnellste, niedrigster preis, abflugzeit, ankunftszeit
  le moins cher, le plus rapide, prix croissant, prix decroissant, heure de depart
  mas barato, mas rapido, precio mas bajo, hora de salida
`);
/**
 * How a trip is made. The same words are said of a return of goods, of a better seat and of a setting, so on a signed-in
 * site only a form that searches makes them a part of a search.
 */
const TRIP = list(`
  round trip, return, one way, multi city, economy, economy class, premium economy, business class, first class, direct, duration, distance, relevance
  hin und zuruck, nur hinflug, gabelflug, dauer, entfernung, relevanz
  aller retour, aller simple, multi destinations, classe economique, classe affaires, premiere classe, duree, pertinence
  ida y vuelta, solo ida, varios destinos, clase turista, clase ejecutiva, primera clase, duracion, relevancia
`);
/** They pay with what the site holds for the owner, so on a signed-in site only a form that searches makes them a filter. */
const SPENDS = list(`use miles, use points, usar millas`);
/** To look at one of what was found, or to take it to the next page. The name begins so. */
const TAKE = list(`
  select, choose, pick, view, see, details, show details, flight details, view details, price details, fare details, hotel details, room details, car details, trip details, offer details, view deal, see deal, see rooms, view rooms, view prices, see prices
  auswahlen, wahlen, wahle, ansehen, details, details anzeigen, zum angebot, angebot ansehen, zimmer ansehen, preise ansehen, flug auswahlen, flug wahlen
  selectionner, choisir, voir, details, voir l offre, voir les details, voir les prix, voir les chambres
  seleccionar, elegir, escoger, ver, detalles, ver oferta, ver detalles, ver precios, ver habitaciones
`);
/** In German the verb comes last: "Flug auswählen". Of other languages the end of a name says nothing. */
const TAKE_LAST = list(`auswahlen, wahlen, ansehen`);
/** What one does with something that was found, and what was found: for a signed-in site, where both have to be there. */
const TAKES = words(
  `select, choose, pick, view, see, show, auswahlen, wahlen, wahle, ansehen, anzeigen, zeigen, zum, zur, selectionner, choisir, voir, afficher, seleccionar, elegir, escoger, ver, mostrar`,
);
const LOOKS = list(`view, see, ansehen, voir, ver`);
const FOUND = words(`
  result, results, flight, flights, fare, fares, hotel, hotels, room, rooms, car, cars, vehicle, vehicles, train, trains, bus, connection, connections, offer, offers, deal, deals, price, prices, details, departure, outbound, inbound, dates, listing, itinerary
  ergebnis, ergebnisse, flug, fluge, tarif, tarife, zimmer, auto, autos, fahrzeug, mietwagen, zug, zuge, verbindung, verbindungen, angebot, angebote, preis, preise, hinflug, ruckflug
  resultat, resultats, vol, vols, chambre, chambres, voiture, voitures, trajet, offre, offres, prix, resultado, resultados, vuelo, vuelos, habitacion, habitaciones, coche, coches, tren, trenes, oferta, ofertas, precio, precios, detalles
`);
const LITTLE = words(
  `the, this, a, all, more, and, for, from, to, at, of, next, den, die, das, dieses, diesen, alle, le, la, les, ce, cette, l, el, los, las, este, esta, todos`,
);
/** To see what was found. "Show my profile" shows it to others, so on a signed-in site `FOUND` has to follow. */
const SHOW = list(`show, view results, see results, afficher, voir les resultats, mostrar, ver resultados`);
const SHOW_LAST = list(`anzeigen`);
/** What is chosen there is an agreement or a setting, and no result. */
const NO_RESULT = list(`
  plan, plans, membership*, subscription*, package plan, tier, trial, default, primary, winner, account, accounts, card, cards, address*, payment*, password*, all, insurance, protection, seat*, bag, bags, file, files, photo*
  tarifwechsel, abo, abos, abonnement*, mitglied*, standard, konto, karte, adresse*, versicherung, sitzplatz*, datei*, forfait, formule, adhesion, compte, carte, assurance, siege*, fichier*
  suscripcion*, membresia, cuenta, tarjeta, direccion*, seguro, asiento*, archivo*
`);
/** With a code and nothing else beside it. The name says of what. */
const TAKE_CODE = list(`
  apply code, apply promo code, apply discount code, apply corporate code, apply company code, apply rate code, code anwenden, firmencode anwenden, rabattcode anwenden, appliquer le code, aplicar codigo
`);
/** The same words put a gift or a coupon into the owner's account. There only a form that searches makes them a price. */
const KEEP_CODE = list(`
  apply discount, apply coupon, use code, add code, code einlosen, gutschein anwenden, utiliser le code, usar codigo
`);
/** The same, where a form holds a code and no other text. */
const APPLY = list(`apply, ok, go, use, add, anwenden, ubernehmen, appliquer, valider, aplicar`);
const CODE = list(`
  code, codes, promo*, coupon*, voucher*, discount*, corporate id, company id, rate code, contract number, awd, cdp, bcd
  gutschein*, rabatt*, aktionscode, firmencode, firmennummer, bon de reduction, code promo, remise, cupon*, codigo*, descuento*
`);
/** To end what one chooses in a calendar or a menu. The whole name. */
const PICKED = list(`
  done, apply, close, set, set dates, apply dates, confirm dates, select dates
  fertig, ubernehmen, anwenden, schliessen, daten ubernehmen, auswahl ubernehmen
  termine, terminer, appliquer, fermer, listo, hecho, aplicar, cerrar
`);
/** They say yes to whatever the dialog says, so that has to be known. */
const CONFIRMS = list(
  `confirm, ok, okay, yes, bestatigen, ja, confirmer, valider, oui, confirmar, aceptar, si`,
);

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
/**
 * The whole label of a field that opens a list of places: one word of the first list, and of the second no other. "To"
 * alone may be somebody to whom one writes, and "Share to" is no place.
 */
const PLACES = words(`
  airport, airports, destination, destinations, where, origin, pickup, flying, flughafen, abflughafen, zielflughafen, reiseziel, wohin, woher, abflugort, ankunftsort, abholort, ruckgabeort
  aeroport, aeroports, aeropuerto, aeropuertos, origen, destino
`);
const BESIDE_PLACE = words(`
  city, cities, station, location, country, region, or, and, the, a, of, from, to, are, you, going, leaving, departure, arrival, return, drop, off, up, pick, choose, select, enter, search, for, is
  stadt, ort, bahnhof, oder, und, von, nach, bis, der, die, das, fliegen, sie, mochten, wahlen, eingeben, suchen, ville, gare, ou, et, de, d, vers, depart, arrivee, l, le, la, choisir, rechercher, ciudad, estacion, o, y, desde, hacia, el, elegir, buscar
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
const withoutNumbers = (n: readonly string[]): string[] => n.filter((w) => !isNumber(w));
const begins = (phrases: readonly (readonly string[])[], n: readonly string[]): boolean =>
  phrases.some((p) => at(p, n, 0));
const ends = (phrases: readonly (readonly string[])[], n: readonly string[]): boolean =>
  phrases.some((p) => n.length > p.length && at(p, n, n.length - p.length));
/** Whether each thing that a control is called by fits. */
const each =
  (fits: (name: readonly string[]) => boolean) =>
  (words: readonly string[]): boolean =>
    words.length > 0 && namesIn(words).every(fits);

const isSearchName = (n: readonly string[]): boolean =>
  begins(SEARCH, n) || ends(SEARCH_LAST, n) || isWhole(SEARCH_ANEW, n);
export const isStepOn = each((n) => isWhole(STEP_ON, n));
const isMoreName = (n: readonly string[]): boolean => isWhole(MORE, withoutNumbers(n));
const isFilterName = (n: readonly string[]): boolean => isWhole(FILTERS_WHOLE, n);
/** "Non-stop only (12)": the number of what is left says nothing of what it does. */
const isWishName = (n: readonly string[]): boolean => {
  const plain = isNumber(n.at(-1) ?? '') ? n.slice(0, -1) : n;
  return isWhole(WISH, n) || isWhole(WISH, plain);
};
const isTripName = (n: readonly string[]): boolean =>
  isWhole(TRIP, isNumber(n.at(-1) ?? '') ? n.slice(0, -1) : n);
/**
 * The whole name stands on a reviewed list, so nothing else can be meant, also when a word in it would do something
 * elsewhere: "Clear all filters", "Apply code", "Add nearby airports".
 */
export const isListedWhole = each(
  (n) =>
    isMoreName(n) ||
    isFilterName(n) ||
    isWishName(n) ||
    isWhole(SEARCH_ANEW, n) ||
    isWhole(TAKE_CODE, n) ||
    begins([['more', 'results']], n),
);
export const spendsPoints = each((n) => isWhole(SPENDS, n));
/** Of what they are said nobody can tell by the name: "Clear all" and "Return". */
export const isOfWhatIsAround = each((n) => isWhole(CLEARS, n) || isTripName(n));
export const isTrip = each(isTripName);
export const isKeepingCode = each((n) => isWhole(KEEP_CODE, n));
export const isSearchFor = each(isSearchName);
export const isSortOrFilter = each((n) => begins(SORT, n) || begins(FILTER, n));
export const isSortOrFilterBy = each(
  (n) => begins(SORT, n) || isWhole(FILTER_ALONE, withoutNumbers(n)) || begins(FILTER_BY, n),
);
/** On a public page, where nobody is there for whom something could be kept. */
export const isShow = each((n) => begins(SHOW, n) || ends(SHOW_LAST, n));
export const isTake = each(
  (n) => n.length <= 12 && (begins(TAKE, n) || ends(TAKE_LAST, n)) && !holds(NO_RESULT, n),
);
/** A number, a time, or a code of two or three letters, such as that of an airline or of a currency. */
const isMark = (w: string): boolean => /\d/.test(w) || /^[a-z]{1,3}$/.test(w);
/** "Choose flight LX 318", "View deal", "Details": what one does with it, what was found, and nothing that code does not know. */
const isOfFound = (n: readonly string[]): boolean =>
  n.length <= 12 &&
  !holds(NO_RESULT, n) &&
  (isWhole(LOOKS, n) ||
    (n.some((w) => FOUND.has(w)) &&
      n.every((w, i) => FOUND.has(w) || LITTLE.has(w) || TAKES.has(w) || (i > 1 && isMark(w)))));
/** On a signed-in site: one of its names says what was found, and the others say no more than "Select". */
export const isTakeOfFound = (given: readonly string[]): boolean => {
  const names = namesIn(given);
  return names.some(isOfFound) && names.every((n) => isOfFound(n) || n.every((w) => TAKES.has(w)));
};
export const isPicked = each((n) => isWhole(PICKED, n) || isWhole(CONFIRMS, n));
export const isConfirming = (given: readonly string[]): boolean =>
  namesIn(given).some((n) => isWhole(CONFIRMS, n));
export const isApplying = each((n) => isWhole(APPLY, n));
/** A button that a form of a search may have beside its "Search": a day, "1 adult", "Round trip", "Swap". */
export const isPartOfSearch = (n: readonly string[]): boolean =>
  isSearchName(n) ||
  isMoreName(n) ||
  isFilterName(n) ||
  isWishName(n) ||
  isTripName(n) ||
  isStepper(n) ||
  isCount(n) ||
  isOfCalendar(n) ||
  isWhole(TAKE_CODE, n) ||
  isWhole(CLEARS, n);
export { isSearchName };

/** A field for a place to look for. "Country" may be the owner's own. */
export const isPlaceToLook = (a: RawAsk): boolean => {
  const n = plainWords(a.label) ?? [];
  return (
    kindOf(a) === 'plain' &&
    n.some((w) => PLACES.has(w)) &&
    n.every((w) => PLACES.has(w) || BESIDE_PLACE.has(w))
  );
};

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
