/** The reviewed lists of words on controls, in English, German, French and Spanish. Without accents, in small letters. */

/** A phrase to a line. A word that ends in `*` stands for all that begin so. */
const list = (text: string): readonly (readonly string[])[] =>
  text
    .trim()
    .split(/\s*[\n,]\s*/)
    .map((p) => p.split(' '));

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
  create password, choose password, create account, create an account, create my account, create your account, open account, open an account
  add passkey, create passkey, create a passkey, set up passkey, remove passkey, delete account, forgot password
  passwort andern, passwort zurucksetzen, neues passwort, kennwort andern, kennwort zurucksetzen, passwort speichern, passwort festlegen
  konto erstellen, konto anlegen, konto eroffnen, benutzerkonto*, passkey erstellen, passwort vergessen
  changer le mot de passe, changer mon mot de passe, modifier le mot de passe, reinitialiser le mot de passe, nouveau mot de passe, creer un compte
  creer mon compte, ouvrir un compte, creer un mot de passe, mot de passe oublie, creer une cle d acces
  cambiar contrasena, cambiar la contrasena, restablecer contrasena, restablecer la contrasena, nueva contrasena, crear cuenta, crear una cuenta, crear mi cuenta
  abrir cuenta, crear contrasena, olvide mi contrasena, crear clave de acceso
`);
/** They make an account when the form holds a password, and are a write when it does not. */
const JOIN = list(`
  sign up, sign me up, register, register now, join, join now, get started
  registrieren, jetzt registrieren, anmelden, mitglied werden, s inscrire, inscription, m inscrire, je m inscris
  registrarse, registrarme, registrate, unirse, inscribirse
`);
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
const at = (phrase: readonly string[], words: readonly string[], from: number): boolean =>
  phrase.every((p, i) => fits(p, words[from + i]));

const holds = (phrases: readonly (readonly string[])[], words: readonly string[]): boolean =>
  phrases.some((p) => words.some((_, i) => at(p, words, i)));
const isWhole = (phrases: readonly (readonly string[])[], words: readonly string[]): boolean =>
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
export const isPasswordChange = (words: readonly string[]): boolean => holds(PASSWORD, words);
export const isJoin = (words: readonly string[]): boolean => holds(JOIN, words);
export const isWrite = (words: readonly string[]): boolean => holds(WRITE, words);
export const isRefusal = (words: readonly string[]): boolean => isWhole(REFUSE, words);
/** It begins or ends with a word of search and is on no other list. */
export const isSearch = (words: readonly string[]): boolean =>
  beginsOrEnds(SEARCH, words) &&
  ![isOrder, isBooking, isSignature, isPasswordChange, isJoin, isWrite].some((on) => on(words));

/** What a page says about money beside a booking. */
export function moneyWords(text: string): { free: string[]; charges: string[] } {
  const words = plainWords(text);
  if (words === null) return { free: [], charges: ['unreadable'] };
  const { rest, found } = without(FREE, words);
  return { free: found, charges: without(CHARGE, rest).found };
}
