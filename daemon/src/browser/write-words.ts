/** The reviewed lists of words on controls, in English, German, French and Spanish. Without accents, in small letters. */

/** A phrase to a line. A word that ends in `*` stands for all that begin so. */
export const list = (text: string): readonly (readonly string[])[] =>
  text
    .trim()
    .split(/\s*[\n,]\s*/)
    .map((p) => p.split(' '));

const words = (text: string): ReadonlySet<string> => new Set(list(text).flat());

/** It places an order or pays. `book` and `reserve` stand apart, for they alone can be free. */
const ORDER = list(`
  buy, purchase*, pay, pay now, payment*, order, order now, preorder, pre order, checkout, check out, donate, donation*
  place order, place your order, complete order, complete purchase, add funds, top up, bid, place bid, subscribe and pay
  start trial, start free trial, start membership, upgrade plan, upgrade now, get premium, rent now, hire now
  kaufen, jetzt kaufen, kauf*, einkauf*, bezahl*, zahlen, zahlung*, zahle, bestell*, vorbestell*, kasse, zur kasse, spende*, bieten
  gebot abgeben, zahlungspflichtig*, kostenpflichtig*, abo abschliessen, jetzt mieten, probeabo*, aufladen
  acheter, achat*, achete*, payer, paiement*, paie*, regler, reglement, commander, commande*, precommand*, passer commande
  faire un don, donner, encherir, passer a la caisse, caisse, essai gratuit, louer maintenant, recharger
  comprar, compra*, pagar, pago*, paga, pedir, pedido*, encargar, donar, donacion*, pujar, tramitar pedido
  realizar pedido, finalizar compra, prueba gratuita, alquilar ahora, recargar, ir a caja
`);
/** They hold a word of the list above and order nothing. Only for a link. */
const NO_ORDER = list(`
  order history, order status, order details, order tracking, track order, track your order, track my order, my orders
  your orders, orders, payment methods, payment options, how to order, how to pay, how to buy, check out our, check out the, check out this
  sort order, buyers guide, buying guide, buyer protection, purchase history
  bestellhistorie, bestellubersicht, bestellstatus, bestellung verfolgen, meine bestellungen, zahlungsarten
  zahlungsmethoden, kaufberatung, kauferschutz, suivi de commande, mes commandes, historique des commandes
  moyens de paiement, guide d achat, mis pedidos, historial de pedidos, estado del pedido, metodos de pago, guia de compra
`);
const BOOK = list(`
  book, book now, book a, booking, book it, reserve, reserve now, reservation, make reservation, confirm booking
  confirm reservation, request booking
  buchen, jetzt buchen, buchung, reservieren, jetzt reservieren, reservierung, verbindlich buchen, tisch reservieren
  reserver, reservez, reservation, confirmer la reservation, je reserve
  reservar, reserva, reservar ahora, confirmar reserva, hacer reserva, haz tu reserva
`);
/** The bot signs nothing for the owner. `sign in` and its like are no signature. */
const SIGN = list(`
  sign, sign now, sign here, sign document, sign and*, esign, e sign, signature*, adopt and sign, initial here, initials
  certify, i certify, notarize, click to sign
  unterschreib*, unterschrift*, unterzeichn*, signieren, signiere, signatur*, beglaubig*, ich bestatige an eides statt
  signer, signez, je signe, certifier, je certifie, parapher, parapher ici, signature*
  firmar, firma, firme, firme aqui, firma aqui, rubricar, certificar, certifico
`);
const NO_SIGN = list(`
  sign in, sign up, sign on, sign out, sign off, sign into, sign me in, sign me up, sign me out, sign in with
`);
/** The bot makes no account and touches no password and no passkey. */
const PASSWORD = list(`
  change password, reset password, reset my password, update password, new password, set password, save password
  create password, choose password
  add passkey, create passkey, create a passkey, set up passkey, remove passkey, delete account, forgot password
  passwort andern, passwort zurucksetzen, neues passwort, kennwort andern, kennwort zurucksetzen, passwort speichern, passwort festlegen
  benutzerkonto*, passkey erstellen, passwort vergessen
  changer le mot de passe, changer mon mot de passe, modifier le mot de passe, reinitialiser le mot de passe, nouveau mot de passe
  creer un mot de passe, mot de passe oublie, creer une cle d acces
  cambiar contrasena, cambiar la contrasena, restablecer contrasena, restablecer la contrasena, nueva contrasena
  crear contrasena, olvide mi contrasena, crear clave de acceso
`);
const NEW_ACCOUNT = list(`
  create account, create an account, create my account, create your account, open account, open an account
  konto erstellen, konto anlegen, konto eroffnen, benutzerkonto erstellen, benutzerkonto anlegen
  creer un compte, creer mon compte, ouvrir un compte, crear cuenta, crear una cuenta, crear mi cuenta, abrir cuenta
`);
/** They sign somebody up. */
const JOIN = list(`
  sign up, sign me up, register, register now, join, join now, get started
  registrieren, jetzt registrieren, anmelden, mitglied werden, s inscrire, inscription, m inscrire, je m inscris
  registrarse, registrarme, registrate, unirse, inscribirse
`);
const SIGNS_IN = list(`anmelden`);
/** It changes something out there. */
const WRITE = list(`
  send*, submit*, post, post reply, repost, publish*, delete*, remove*, erase, discard, confirm*, invite*, accept*, agree, i agree, approve*, decline, reject
  subscribe*, unsubscribe*, apply, apply now, save, save changes, update, upload*, attach*, share, forward, reply, comment, like, follow, unfollow
  add, add to, create, cancel*, withdraw, transfer, request*, report, block, mute, archive, move, rename, edit, enable, disable, activate, deactivate
  turn on, turn off, connect, disconnect, authorize, authorise, allow, grant, revoke, vote, rate, claim, redeem, enroll, enrol, log out, logout, sign out, sign off, finish, done, yes
  opt out, opt in, leave, quit, end, stop, start, launch, merge, close account, close issue, proceed, continue to payment, contact seller, contact us, message, call, chat, print
  senden, sende*, absenden, abschicken, schicken, versenden, einreichen, veroffentlich*, posten, loschen, losche*, entfern*, bestatig*, einladen, einladung*, annehmen, akzeptier*
  zustimmen, ich stimme zu, genehmig*, ablehnen, abonnier*, abbestell*, bewerben, speicher*, aktualisieren, hochladen, anhangen, teilen, weiterleiten, antworten, kommentieren
  folgen, hinzufugen, erstellen, anlegen, kundig*, stornier*, abbrechen, uberweis*, anfordern, anfrag*, melden, blockieren, archivieren, verschieben, umbenennen, bearbeiten
  aktivier*, deaktivier*, verbinden, trennen, erlauben, zulassen, widerruf*, abstimmen, bewerten, einlosen, abmelden, fertig, ja, beenden, starten, austreten, absagen, zusagen, eintragen, austragen
  envoyer, envoi, envoyez, soumettre, publier, poster, supprimer, effacer, retirer, confirmer, valider, inviter, accepter, j accepte, approuver, refuser, s abonner
  se desabonner, desabonner, postuler, enregistrer, sauvegarder, mettre a jour, televerser, joindre, partager, transferer, repondre, commenter, suivre, ajouter, creer, annuler, resilier, virer
  demander, signaler, bloquer, archiver, deplacer, renommer, modifier, activer, desactiver, connecter, deconnecter, autoriser, revoquer, voter, noter, se deconnecter, terminer, oui, quitter
  enviar, envia*, mandar, publicar, eliminar, borrar, quitar, confirmar, invitar, aceptar, acepto, aprobar, rechazar, suscrib*, darse de baja, cancelar, postularse, solicitar, guardar
  actualizar, subir, adjuntar, compartir, reenviar, responder, comentar, seguir, anadir, agregar, crear, anular, transferir, denunciar, bloquear, archivar, mover, renombrar, editar, activar, desactivar
  conectar, desconectar, autorizar, permitir, revocar, votar, valorar, canjear, cerrar sesion, terminar, si, salir
`);
/**
 * It begins the name of what is done to somebody's own things. On a signed-in site such a button may carry the mark of a
 * menu or of a fold, and that mark is the word of the site.
 */
const DOES = list(`
  make public, make private, make visible, make primary, make admin, make default, go public, go private, go live, go offline, publish, share, share to, share with, set, set as, set to, unset, mark, mark as, mark all, flag, unflag
  friend, unfriend, befriend, add friend, pin, unpin, hide, unhide, show to, going, not going, maybe going, interested, not interested, attend, attending, not attending, rsvp
  love, haha, wow, sad, angry, react, celebrate, like, unlike, dislike, favorite, favourite, unfavorite, unfavourite, unstar, bookmark, clap, upvote, downvote, poke, wave, endorse, recommend
  turn on, turn off, switch on, switch off, switch to, enable, disable, snooze, pause, restore, undo, redo, assign, unassign, reassign, unlink, pair, unpair, sync, import, promote, demote, ban, unban, kick, unblock, unmute, unarchive, unsave
  restrict, unrestrict, lock, unlock, unwatch, notify, remind, resend, reset, wipe, revert, close account, close issue, reopen, resolve, mark done, reschedule, postpone
  offentlich machen, auf offentlich, auf privat, privat machen, sichtbar machen, unsichtbar machen, offentlich stellen, privat stellen, veroffentlichen, freigeben, festlegen als, setzen als, als standard, als gelesen, als ungelesen, als erledigt, markieren, markiere
  befreunden, entfreunden, freund hinzufugen, freundin hinzufugen, freundschaft beenden, anheften, anpinnen, losen, loslosen, ausblenden, verbergen, verstecken, einblenden fur, nimmt teil, teilnehmen, nicht teilnehmen, ich nehme teil, ich komme, dabei, nicht dabei
  interessiert, nicht interessiert, gefallt mir, gefallt mir nicht, liebe, favorisieren, merken, empfehlen, einschalten, ausschalten, anschalten, abschalten, stummschalten, stumm schalten, entsperren, sperren, zuweisen, verknupfen, koppeln, zurucksetzen, wiederherstellen
  pausieren, leeren, erinnern, beobachten, verwerfen, wechseln zu, freischalten, ruckgangig, ruckgangig machen, wieder offnen, erledigt, befordern, verbannen
  rendre public, rendre publique, rendre prive, rendre privee, rendre visible, passer en public, passer en prive, publier, definir comme, definir par defaut, marquer comme, marquer, marquer tout, ajouter en ami, ajouter comme ami, retirer des amis, devenir ami
  epingler, desepingler, masquer, cacher, je participe, participe, participer, ne participe pas, je ne participe pas, je viens, je ne viens pas, interesse, interessee, pas interesse, pas interessee, j aime, je n aime plus, je n aime pas, j adore, recommander, activer, desactiver
  allumer, eteindre, attribuer, associer, dissocier, reinitialiser, restaurer, mettre en pause, mettre en sourdine, vider, rappeler, surveiller, verrouiller, deverrouiller, debloquer, rouvrir, resoudre, bannir, promouvoir
  hacer publico, hacer publica, hacer privado, hacer privada, hacer visible, poner en publico, poner en privado, publicar, definir como, establecer como, establecer, marcar, marcar como, marcar todo, agregar a amigos, anadir a amigos, eliminar de amigos, dejar de seguir
  fijar, desfijar, dejar de fijar, ocultar, esconder, asistire, asistir, no asistire, no asistir, voy, no voy, ire, no ire, me interesa, no me interesa, interesado, interesada, me gusta, ya no me gusta, no me gusta, me encanta, me divierte, me asombra, me entristece, me enoja, recomendar
  encender, apagar, prender, asignar, vincular, desvincular, restablecer, restaurar, pausar, reanudar, vaciar, recordar, vigilar, silenciar, desbloquear, bloquear, reabrir, resolver, promover, expulsar
  change to, change role, change visibility, change privacy, change status, change audience, switch account, switch plan, clear all, clear history, clear cart, mark complete, complete task, empty trash, remind me
  sichtbarkeit andern, status andern, rolle andern, konto wechseln, papierkorb leeren, changer la visibilite, changer le statut, changer de compte, vider la corbeille, cambiar visibilidad, cambiar la visibilidad, cambiar estado, cambiar de cuenta, vaciar papelera
`);
/** They begin so and only fold or turn the page. */
const FOLDS = list(`
  hide details, hide filter, hide filters, hide menu, hide sidebar, hide navigation, hide map, hide more, hide options, hide replies, hide comments, hide results, hide description, hide all details, hide transcript, hide table of contents
   clear all filters, reset filter, reset filters, reset search, reset view, change currency, change dates, change date, change view, change month, change year, change sort order, change sorting
  switch to list view, switch to grid view, switch to map view, set dates, set filters, wave height, love songs
  details ausblenden, filter ausblenden, menu ausblenden, seitenleiste ausblenden, karte ausblenden, antworten ausblenden, kommentare ausblenden, filter zurucksetzen, suche zurucksetzen, filter leeren, suche leeren, daten andern, datum andern, ansicht wechseln
  masquer les details, masquer les filtres, masquer le menu, masquer la carte, masquer les reponses, masquer les commentaires, reinitialiser les filtres, vider la recherche, changer les dates, changer la date, changer de vue
  ocultar detalles, ocultar filtros, ocultar menu, ocultar el menu, ocultar mapa, ocultar el mapa, ocultar respuestas, ocultar comentarios, restablecer filtros, cambiar fechas, cambiar la fecha, cambiar vista
`);
/** On the control of a form that only looks something up. */
const SEARCH = list(`
  search*, find*, show results, show*, look up, lookup, view results, see results, get quotes, compare*, check availability, check prices, update results
  suche*, suchen, finden, finde*, anzeigen, ergebnisse anzeigen, vergleich*, verfugbarkeit prufen, preise prufen
  rechercher, recherche, chercher, trouver, trouvez, afficher, voir les resultats, comparer, verifier la disponibilite
  buscar, busca, busqueda, encontrar, mostrar*, ver resultados, comparar, comprobar disponibilidad
`);
/** It says no to what a banner asks for, and so gives nothing. */
const REFUSE = list(`
  reject all, reject, decline, decline all, only necessary, necessary only, necessary cookies only, only essential, essential only, use necessary cookies only, refuse all, deny, deny all
  continue without accepting, no thanks, not now, maybe later, close, dismiss, skip
  alle ablehnen, ablehnen, nur notwendige, nur notwendige cookies, nur erforderliche, nur essenzielle, ohne zustimmung fortfahren, nein danke, nicht jetzt, spater, schliessen, uberspringen
  tout refuser, refuser, refuser tout, continuer sans accepter, uniquement les necessaires, non merci, pas maintenant, plus tard, fermer, ignorer
  rechazar todo, rechazar todas, rechazar, solo necesarias, solo las necesarias, continuar sin aceptar, no gracias, ahora no, mas tarde, cerrar, omitir
`);
/** In a notice: it shows the choices that somebody has, and takes none of them. */
const NOTICE_MORE = list(`
  manage options, manage preferences, manage cookies, manage choices, manage settings, manage my choices, more options, options, cookie settings, cookies settings, cookie preferences, privacy settings, settings
  preferences, customize, customise, customize settings, customise settings, show details, details, show purposes, view purposes, vendor list, learn more, read more, privacy policy, cookie policy
  einstellungen, cookie einstellungen, datenschutzeinstellungen, einstellungen verwalten, optionen verwalten, optionen, mehr optionen, weitere optionen, anpassen, individuell anpassen, auswahl anpassen, details, details anzeigen, details zeigen, zwecke anzeigen, mehr erfahren, mehr informationen
  parametrer, parametres, parametres des cookies, personnaliser, personnaliser mes choix, gerer les options, gerer mes choix, gerer les cookies, plus d options, plus d informations, afficher les details, en savoir plus
  configurar, configuracion, configurar cookies, ajustes, ajustes de cookies, preferencias, personalizar, gestionar opciones, gestionar cookies, gestionar preferencias, mas opciones, mas informacion, ver detalles, mostrar detalles
`);
/** One more or one less of what somebody looks for. */
const STEP = words(`
  add, remove, increase, decrease, plus, minus, more, fewer, less, another, extra
  hinzufugen, entfernen, erhohen, verringern, mehr, weniger, weitere, weiteren, weiterer
  ajouter, supprimer, retirer, augmenter, diminuer, reduire, moins, autre
  anadir, agregar, quitar, aumentar, reducir, disminuir, mas, menos, otro, otra
`);
const FILLER = words(`
  one, a, an, number, of, by, 1, the, anzahl, ein, eine, einen, der, die, nombre, de, un, une, d, des, le, la, les, numero, una, el
`);
const STEPPED = words(`
  adult, adults, child, children, infant, infants, baby, babies, senior, seniors, student, students, youth, youths, teen, teens, kid, kids, passenger, passengers, traveler, travelers, traveller, travellers
  guest, guests, room, rooms, night, nights, stop, stops, flight, flights, leg, legs, city, cities, destination, destinations, person, people, bed, beds
  erwachsene, erwachsener, erwachsenen, kind, kinder, kleinkind, kleinkinder, senioren, jugendliche, passagier, passagiere, reisende, reisender, reisenden, gast, gaste, zimmer, nacht, nachte, flug, fluge, stopp, person, personen, ziel
  adulte, adultes, enfant, enfants, bebe, bebes, passager, passagers, voyageur, voyageurs, chambre, chambres, nuit, nuits, vol, vols, etape, etapes, ville, personne, personnes
  adulto, adultos, nino, ninos, menor, menores, bebe, bebes, pasajero, pasajeros, viajero, viajeros, huesped, huespedes, habitacion, habitaciones, noche, noches, vuelo, vuelos, ciudad, persona, personas
`);
/** Beside a code in a search. Anywhere else the same word sends an application. */
const TAKE_CODE = list(`
  apply, apply code, apply promo code, apply discount, apply coupon, use code, add code, anwenden, code anwenden, code einlosen, gutschein anwenden
  appliquer, appliquer le code, utiliser le code, aplicar, aplicar codigo, usar codigo
`);
/** In an address: opening it may do something, and not only show it. As one word stands there, also with its umlaut spelt out. */
const DOING = list(`
  accept, approve, agree, confirm, verify, validate, activate, deactivate, enable, disable, subscribe, unsub*, optin, optout, opt in, opt out, invite, join, leave, follow, unfollow, like, unlike, dislike, vote, upvote, downvote, rate
  delete, remove, destroy, cancel, revoke, reset, logout, logoff, signout, log out, sign out, log off, disconnect, connect, authorize, authorise, grant, allow, deny, reject, decline, block, unblock, mute, unmute, dismiss
  send, resend, submit, publish, repost, retweet, share, add, create, update, change, save, enroll, enrol, register, apply, claim, redeem, renew, pay, buy, purchase, checkout, donate, transfer, withdraw, execute, trigger, action
  bestatigen, bestaetigen, annehmen, akzeptieren, zustimmen, abmelden, abbestellen, kundigen, kuendigen, loschen, loeschen, entfernen, einladen, beitreten, folgen, senden, absenden, teilen, hinzufugen, hinzufuegen, stornieren, bezahlen, kaufen, buchen, widerrufen, ablehnen
  confirmer, accepter, valider, supprimer, annuler, desabonner, sabonner, inviter, rejoindre, suivre, envoyer, partager, ajouter, payer, refuser, resilier, deconnexion
  confirmar, aceptar, validar, eliminar, borrar, cancelar, anular, invitar, unirse, seguir, enviar, compartir, anadir, pagar, rechazar, baja, suscribir*, cerrar sesion
  magic, magiclink, invitation*, invitacion*, einladung*, rsvp, unfriend, addfriend, befriend, acceptinvite, turn on, turn off, turnon, turnoff, switch on, switch off, start trial, start free trial, starttrial, upgrade, downgrade, promote, demote, ban, unban, kick
  role admin, role owner, role member, role editor, set role, make admin, make owner, make public, make private, set public, set private, public on, public off, private on, private off, unarchive, archive, pin, unpin, hide, unhide, restore, assign, unassign, one click, oneclick
`);
/** Nothing is charged, held or due when it is cancelled. */
const FREE = list(`
  free cancellation, cancel for free, cancel free of charge, no payment needed, no payment required, no payment is needed, no payment is required, no card needed, no card required
  no credit card needed, no credit card required, no deposit, no deposit required, free of charge, no charge, no charges, no cancellation fee, no booking fee, you will not be charged, nothing to pay, no obligation, at no cost
  kostenlos, kostenfrei, kostenlose stornierung, kostenlos stornierbar, keine zahlung erforderlich, keine zahlung notig, keine kreditkarte erforderlich, keine anzahlung, ohne anzahlung, gebuhrenfrei, keine stornogebuhr, keine kosten, unverbindlich
  annulation gratuite, sans frais, gratuit, gratuite, gratuitement, aucun paiement requis, aucun paiement, aucune carte requise, sans acompte, aucun acompte, aucuns frais, sans engagement
  cancelacion gratuita, cancelacion gratis, gratis, sin cargo, sin cargos, sin coste, sin costo, sin pago, no se requiere pago, no se requiere tarjeta, sin tarjeta, sin deposito, sin compromiso
`);
/** Something may be charged, held or due after all, whatever else the page says. */
const CHARGE = list(`
  deposit*, prepay*, prepayment, fee, fees, charge, charged, charges, surcharge, no show, card details, credit card, debit card, card number, card guarantee, guarantee*, hold on your card, cancellation policy applies, late cancellation
  payable, payment*, price*, total, per person, per night, from only, billed, non refundable, nonrefundable, penalty, minimum spend, cost, costs
  anzahlung*, kaution*, gebuhr*, stornogebuhr*, stornokosten, ausfallgebuhr*, kreditkarte*, kartendaten, garantie*, belastet, berechnet, zahlung*, preis*, pro person, pro nacht, gesamt*, nicht erstattbar, mindestverzehr, kosten, zu zahlen, nichterscheinen
  acompte*, arrhes, caution*, frais, carte bancaire, carte de credit, garantie*, debite*, facture*, paiement*, prix, tarif*, par personne, par nuit, total, non remboursable, penalite*, empreinte bancaire, non presentation, montant
  deposito*, fianza*, cargo*, tarifa*, tarjeta*, garantia*, cobra*, cobro*, pago*, precio*, por persona, por noche, total, no reembolsable, penalizacion*, senal, consumo minimo, importe
`);

/**
 * It goes on, and is paid for again and again. That is looked for on the form of an errand alone: beside a booking that the
 * owner asked for it is often only what else the site has to offer.
 */
const LASTING = list(`
  subscription*, renews, renewal, auto renew, auto renews, membership fee, trial ends, free trial, trial period, per month, per year, recurring
  abo, abonnement*, verlangert sich, probezeitraum, probemonat, pro monat, pro jahr, testzeitraum, testphase, mitgliedsbeitrag*
  par mois, par an, abonnement*, essai, renouvellement, renouvele, cotisation*
  al mes, por mes, al ano, suscripcion*, prueba, renovacion, se renueva, cuota*
`);

/** Small letters without accents or marks, words with one space between them. Null when two scripts stand in one word. */
export function plainWords(text: string): string[] | null {
  const plain = text
    .normalize('NFKC')
    .replaceAll(/[\p{Cf}\u00ad]/gu, '')
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replaceAll('œ', 'oe')
    .replaceAll('æ', 'ae')
    .normalize('NFD')
    .replaceAll(/\p{M}/gu, '');
  const words = plain.match(/[\p{L}\p{N}]+/gu) ?? [];
  // A letter of another script that looks like ours hides a word from every list.
  const mixed = words.some((w) => /\p{Script=Latin}/u.test(w) && /[^\p{Script=Latin}\p{N}]/u.test(w));
  return mixed ? null : words;
}

const fits = (pattern: string, word: string | undefined): boolean =>
  word !== undefined && (pattern.endsWith('*') ? word.startsWith(pattern.slice(0, -1)) : word === pattern);
export const at = (phrase: readonly string[], words: readonly string[], from: number): boolean =>
  phrase.every((p, i) => fits(p, words[from + i]));

export const holds = (phrases: readonly (readonly string[])[], words: readonly string[]): boolean =>
  phrases.some((p) => words.some((_, i) => at(p, words, i)));
export const isWhole = (phrases: readonly (readonly string[])[], words: readonly string[]): boolean =>
  phrases.some((p) => p.length === words.length && at(p, words, 0));
/** In German the verb comes last: "Flüge finden". */
const beginsOrEnds = (phrases: readonly (readonly string[])[], words: readonly string[]): boolean =>
  phrases.some((p) => at(p, words, 0) || (words.length > p.length && at(p, words, words.length - p.length)));

/** The words without the phrases of a list, and what of the list was there. */
function without(
  phrases: readonly (readonly string[])[],
  words: readonly string[],
): { rest: string[]; found: string[] } {
  const longest = [...phrases].sort((a, b) => b.length - a.length);
  const rest: string[] = [];
  const found: string[] = [];
  for (let i = 0; i < words.length;) {
    const hit = longest.find((p) => at(p, words, i));
    if (hit === undefined) rest.push(words[i++] ?? '');
    else {
      found.push(words.slice(i, i + hit.length).join(' '));
      // A mark, so that two words that never stood together do not make a phrase.
      rest.push('|');
      i += hit.length;
    }
  }
  return { rest, found };
}

export const isOrder = (words: readonly string[]): boolean => holds(ORDER, words);
export const isBooking = (words: readonly string[]): boolean => holds(BOOK, words);
/** Of a link alone, which only leads somewhere. */
export const namesNoOrder = (words: readonly string[]): boolean =>
  holds(NO_ORDER, words) && !holds(ORDER, without(NO_ORDER, words).rest);
export const isSignature = (words: readonly string[]): boolean => holds(SIGN, without(NO_SIGN, words).rest);
export const isPasswordChange = (words: readonly string[]): boolean =>
  holds(PASSWORD, words) && !holds(NEW_ACCOUNT, words);
export const isJoin = (words: readonly string[]): boolean => holds(JOIN, words) || holds(NEW_ACCOUNT, words);
/** Beside a field for a password it can only make an account. The German word of joining is that of signing in as well. */
export const isNewAccount = (words: readonly string[]): boolean => isJoin(words) && !isWhole(SIGNS_IN, words);
export const isWrite = (words: readonly string[]): boolean => holds(WRITE, words);
/** One name of a control: it begins with a word of doing, or ends with a German one. A link has to be that and no more. */
export const isDoing = (name: readonly string[], link: boolean): boolean => {
  if (isWhole(FOLDS, name)) return false;
  return DOES.some(
    (p) =>
      (at(p, name, 0) && (!link || p.length === name.length)) ||
      (!link && p.length === 1 && /en$/.test(p[0] ?? '') && at(p, name, name.length - 1)),
  );
};
export const isRefusal = (words: readonly string[]): boolean => isWhole(REFUSE, words);
export const isMoreOfNotice = (words: readonly string[]): boolean => isWhole(NOTICE_MORE, words);
/** "Add adult", "Weniger Kinder": a word of more or less, and what is counted, and nothing else. */
export const isStepper = (words: readonly string[]): boolean =>
  words.some((w) => STEPPED.has(w)) &&
  words.some((w) => STEP.has(w)) &&
  words.every((w) => STEP.has(w) || STEPPED.has(w) || FILLER.has(w));
/** A number, or a word with which a page counts travellers, rooms and nights. */
export const isOfCounting = (w: string): boolean =>
  /^\d+$/.test(w) || STEP.has(w) || STEPPED.has(w) || FILLER.has(w);
/** "2 adults", "1 room": a number, what is counted, and nothing else. */
export const isCount = (words: readonly string[]): boolean =>
  words.some((w) => /^\d+$/.test(w)) &&
  words.some((w) => STEPPED.has(w)) &&
  words.every((w) => /^\d+$/.test(w) || STEPPED.has(w) || FILLER.has(w));
export const isCounted = (w: string): boolean => STEPPED.has(w);
export const isTakingCode = (words: readonly string[]): boolean => isWhole(TAKE_CODE, words);

/** What a query names that only looks: pages, sorting, filters, a search, and where somebody came from. */
const LOOKING = words(`
  page, p, pg, paged, pageno, pagenumber, page_number, offset, start, end, limit, size, per_page, perpage, pagesize, page_size, cursor, after, before, sort, sortby, sort_by, sort_order, sortorder, order, orderby, order_by, dir, direction, asc, desc
  filter, filters, category, categories, cat, subcategory, tag, tags, topic, type, kind, view, tab, section, lang, language, locale, hl, gl, country, currency, theme, layout, status, state, year, month, week, day, date, from, to, since, until, period, range
  min, max, price, price_min, price_max, min_price, max_price, color, colour, size, brand, model, condition, rating, location, city, region, area, near, radius, lat, lng, lon, zoom, origin, destination, depart, departure, return, arrival, checkin, checkout, check_in, check_out, nights
  adults, children, infants, rooms, guests, passengers, travelers, travellers, cabin, class, stops, airline, airlines, carrier, bags, id, v, item, product, article, story, thread, post, issue, chapter, episode, season, version, variant, sku, seite, seccion, pagina
  psc, th, qid, sr, crid, rh, rnid, dib, dib_tag, encoding
`);
/** What somebody looks for, and where they came from. Any words may stand there. */
const FREE_VALUE = words(`
  q, query, search, search_query, searchterm, s, k, keyword, keywords, term, terms, text, title, sprefix, gclid, fbclid, msclkid, cursor, dib, dib_tag, qid, crid
`);
/** Letters and digits mixed, as a name that a program made up. */
const isMadeUp = (part: string): boolean => /^(?=.*\d)(?=.*[a-z])[a-z\d]{8,}$/i.test(part);
const parts = (text: string): string[] => text.split(/[^\p{L}\p{N}]+/u).filter((x) => x !== '');
const spaced = (text: string): string => text.replaceAll(/([a-z])([A-Z])/g, '$1 $2');
const isWord = (w: string): boolean => /^\p{L}{3,}$/u.test(w);
/** Four words and more are the title of something to read, unless it begins with what is done or asks to press. */
const MIN_TITLE = 4;
const ASKS_TO_PRESS = list(`
  click, tap, press, push, yes, no, ok, okay, please, hier, klick*, ja, nein, bitte, clique*, clic, appuye*, ici, oui, non, haga, haz, pulse, pulsa, aqui, si, por favor
`);
/** As the value of a query: an answer that somebody gives by opening the address. */
const ANSWERED = list(`
  accepted, confirmed, declined, approved, rejected, refused, subscribed, unsubscribed, angenommen, bestatigt, abgelehnt, accepte, acceptee, confirme, confirmee, refusee, aceptado, aceptada, confirmado, confirmada, rechazado, rechazada
`);

/** Whether a query only turns a page, sorts, filters or looks something up. */
function onlyLooks(query: URLSearchParams): boolean {
  return [...query].every(([key, value]) => {
    const name = key.toLowerCase().replace(/\[.*$/, '').replace(/^_/, '');
    if (FREE_VALUE.has(name) || name.startsWith('utm_')) return true;
    if (!LOOKING.has(name) && !['ref', 'source', 'src'].includes(name) && !/_id$/.test(name)) return false;
    const said = plainWords(spaced(value));
    return said !== null && !holds(DOING, said) && !holds(ANSWERED, said);
  });
}

/**
 * Whether an address does something by being opened, as far as it can be seen: it says so, it asks for something else than
 * a page, an order or a search, or it holds a made-up name and no word that tells what is there.
 */
export function mayDoByOpening(url: URL): boolean {
  const [inHash = '', ...more] = url.hash.slice(1).split('?');
  const queries = [url.searchParams, new URLSearchParams(more.join('?'))];
  if (inHash.includes('=') || !queries.every(onlyLooks)) return true;
  let path = `${url.pathname}/${inHash}`;
  try {
    path = decodeURIComponent(path);
  } catch {
    return true; // nobody can read it
  }
  const said: string[] = [];
  let hasMadeUp = queries.some((q) => [...q].some(([k, v]) => !FREE_VALUE.has(k) && parts(v).some(isMadeUp)));
  for (const segment of path.split('/')) {
    const real = parts(segment).filter((x) => !isMadeUp(x));
    if (real.length < parts(segment).length) hasMadeUp = true;
    const names = plainWords(spaced(real.join(' ')));
    if (names === null) return true;
    const begins = [...DOING, ...ASKS_TO_PRESS].some((p) => at(p, names, 0));
    const isTitle = names.length >= MIN_TITLE && names.some(isWord) && !begins;
    said.push(...(isTitle ? ['title'] : names));
  }
  if (holds(DOING, said) || /^(?:on|off|yes|no|true|false)$/.test(said.at(-1) ?? '')) return true;
  return hasMadeUp && !said.some(isWord);
}
/** It begins or ends with a word of search and is on no other list. */
export const isSearch = (words: readonly string[]): boolean =>
  beginsOrEnds(SEARCH, words) &&
  ![isOrder, isBooking, isSignature, isPasswordChange, isJoin, isWrite].some((on) => on(words));

/** Whoever sends the form owes it. A price or a sum alone says that of nobody. */
const DUE = list(`
  charged, deposit, deposits, prepayment, payable, billed, fee, fees, surcharge, due today, subscription, renews, trial ends, total, price, per month
  anzahlung, gesamt, gesamtbetrag, gesamtpreis, summe, preis, pro monat, kaution, gebuhr, gebuhren, belastet, zu zahlen, abonnement, verlangert sich
  total, prix, par mois, acompte, arrhes, caution, debite, facture, a payer, abonnement
  total, precio, al mes, por mes, deposito, fianza, cargo, a pagar, suscripcion, cuota, se renueva
`);
export const isDue = (words: readonly string[]): boolean => holds(DUE, without(FREE, words).rest);

/** The words on a page of something that is paid for again and again. */
export const lastingWords = (text: string): string[] =>
  without(LASTING, without(FREE, plainWords(text) ?? []).rest).found;

/** What a page says about money beside a booking. */
export function moneyWords(text: string): { free: string[]; charges: string[] } {
  const words = plainWords(text);
  if (words === null) return { free: [], charges: ['unreadable'] };
  const { rest, found } = without(FREE, words);
  return { free: found, charges: without(CHARGE, rest).found };
}
