import { at, holds, isCounted, isOfCounting, isStepper, isWhole, list, plainWords } from './write-words.ts';

/**
 * Where a control stands, by the words around it (R-540). "Done" and "Confirm" mean what their dialog means, so a
 * dialog is a calendar or a count of travellers only when code knows every word of it. One word more, and it is
 * `unplaced`. English, German, French and Spanish.
 */
export type Place = 'calendar' | 'travellers' | 'unplaced';

const words = (text: string): ReadonlySet<string> => new Set(list(text).flat());

/** On the buttons and beside them, in a calendar as in a count. */
const BESIDE = words(`
  done, ok, okay, apply, confirm, close, cancel, reset, clear, select, selected, choose, set, back, next, previous, and, or, to, from, the, of, in, on, for, at, your, a, an, per, max, maximum, min, minimum, up, x
  fertig, ubernehmen, anwenden, bestatigen, schliessen, abbrechen, zurucksetzen, auswahlen, wahlen, ausgewahlt, zuruck, weiter, und, oder, bis, von, vom, zum, der, die, das, den, pro, ihre, im, am
  termine, terminer, appliquer, confirmer, valider, fermer, annuler, reinitialiser, effacer, choisir, selectionner, retour, suivant, precedent, et, ou, au, aux, du, de, le, la, les, par, votre, vos
  listo, hecho, aplicar, confirmar, aceptar, cerrar, cancelar, restablecer, borrar, elegir, seleccionar, volver, siguiente, anterior, y, o, al, del, el, los, las, por, tu, su, tus, sus
`);
const DAYS = words(`
  date, dates, day, days, month, months, week, weeks, year, today, tomorrow, depart, departs, departing, departure, departures, return, returns, returning, arrive, arrival, outbound, inbound, check, checkin, checkout, out, night, nights, stay, trip, travel, round, one, way, flexible, exact, price, prices, lowest, low, high, available, unavailable, calendar, pick, up, drop, off, start, end, time
  january, february, march, april, may, june, july, august, september, october, november, december, jan, feb, mar, apr, jun, jul, aug, sep, sept, oct, nov, dec, monday, tuesday, wednesday, thursday, friday, saturday, sunday, mon, tue, tues, wed, thu, thur, thurs, fri, sat, sun, mo, tu, we, th, fr, sa, su, m, t, w, f, s, st, nd, rd, am, pm, k, chf, eur, usd, gbp
  datum, daten, tag, tage, monat, monate, woche, wochen, heute, morgen, hinflug, ruckflug, hinreise, ruckreise, hinfahrt, ruckfahrt, anreise, abreise, abflug, ankunft, nacht, nachte, preis, preise, flexibel, kalender, reisedaten, reise, abholung, ruckgabe, uhr
  januar, februar, marz, mai, juni, juli, oktober, dezember, mrz, okt, dez, montag, dienstag, mittwoch, donnerstag, freitag, samstag, sonntag, di, mi, do, so, d
  jour, jours, mois, semaine, semaines, aujourd, hui, demain, depart, aller, simple, arrivee, sejour, nuit, nuits, prix, flexibles, calendrier, janvier, fevrier, mars, avril, mai, juin, juillet, aout, septembre, octobre, novembre, decembre, janv, fevr, avr, juil, lundi, mardi, mercredi, jeudi, vendredi, samedi, dimanche, lun, mer, jeu, ven, sam, dim, ma, me, je, ve, di, l, j, v
  fecha, fechas, dia, dias, mes, meses, semana, semanas, hoy, manana, salida, regreso, ida, vuelta, llegada, entrada, estancia, noche, noches, precio, precios, calendario, enero, febrero, marzo, abril, mayo, junio, julio, agosto, septiembre, setiembre, octubre, noviembre, diciembre, ene, abr, ago, dic, lunes, martes, miercoles, jueves, viernes, sabado, domingo, mie, jue, vie, sab, lu, mi, ju, vi, do
`);
const AGES = words(`
  age, ages, aged, old, year, years, yrs, month, months, under, over, seat, lap, with, own, cabin, class, economy, premium, business, first, bedroom, bedrooms, occupancy, traveling, travelling, count, add, at, time, travel
  alter, jahr, jahre, jahren, monate, ab, unter, uber, schoss, sitz, sitzplatz, kabine, klasse, reiseklasse, belegung, zeitpunkt, reise
  ans, mois, moins, plus, siege, genoux, cabine, classe, economique, affaires, premiere, occupation, sur
  edad, ano, anos, meses, menos, mas, asiento, regazo, cabina, clase, turista, ejecutiva, primera, ocupacion, en
`);

/** They are said of the thing in question, and "Cancel" alone is the way out of any dialog. */
const DOES_MORE = list(`
  delete*, remove*, cancel, cancels, canceled, cancelled, cancelling, canceling, deactivat*, disabl*, enabl*, leave, leaving, quit, close account, close your, close this, close my, closing, make public, make private, make it, make your, public, everyone, anyone, visible to, unsubscribe*, subscribe*, unfollow, unfriend, block, blocked, report, discard*, erase, erased, revoke*, disconnect*, log out, sign out, log off, send*, share, shared, sharing, publish*, post, save*, change, changes, update*, transfer*, invite*, accept*, agree*, permanent*, undone, undo, irreversible, are you sure, really, reset all, clear all, settings, password*, delete account, order*, pay, payment*, buy, purchase*, charge*, book, booking, reserve*, reservation, membership*, account
  losch*, entfern*, stornier*, kundig*, deaktivier*, aktivier*, verlassen, konto, offentlich, jeder, alle konnen, sichtbar, abbestell*, blockier*, melden, verwerfen, widerruf*, trennen, abmelden, sende*, teilen, geteilt, veroffentlich*, speicher*, andern, anderung*, aktualisier*, ubertrag*, einlad*, akzeptier*, zustimm*, endgultig, unwiderruflich, ruckgangig, wirklich, sind sie sicher, bist du sicher, einstellung*, passwort*, bestell*, bezahl*, zahlung*, kauf*, buchung*, buchen, reservier*, mitglied*
  supprim*, retir*, annule, annulee, annules, annulation, desactiv*, activ*, quitter, public, publique, tout le monde, visible, desabonn*, bloqu*, signaler, abandonner, revoqu*, deconnect*, envoy*, envoi, partag*, publi*, enregistr*, sauvegard*, modifi*, mettre a jour, transfer*, invit*, accept*, definitif, definitivement, irreversible, etes vous sur, es tu sur, vraiment, parametre*, compte, mot de passe, command*, pay*, paiement*, achat*, achet*, reserv*, adhesion*
  elimin*, borrar cuenta, borrara, borrado, quit*, cancelacion, cancelada, cancelado, cancelara, desactiv*, activ*, salir, abandonar, publico, publica, todos pueden, visible, bloque*, denunci*, descart*, revoc*, desconect*, enviar, envia*, compart*, public*, guard*, cambi*, actualiz*, transfer*, invit*, permanente*, definitiv*, irreversible, esta seguro, estas seguro, realmente, ajustes, configuracion, cuenta, contrasena, pedido*, pag*, compr*, reserv*, suscri*
`);
const WAYS_OUT = list(`cancel, abbrechen, annuler, cancelar, clear all, reset all`);
/** They hold such a word and are said of a price or a place. */
const HARMLESS = list(`
  free cancellation, free cancelation, cancellation policy, kostenlose stornierung, annulation gratuite, cancelacion gratuita, leave from, leaving from, leave on, leaving on, change dates, change month, change date
`);
/** The same on a page without a dialog. A page says much, so here only what is said of the owner's own things. */
const AT_STAKE = list(`
  will be cancelled, will be canceled, will be deleted, will be removed, will be deactivated, will be closed, will be public, delete your, delete this, delete my, remove this, remove your, deactivate your, close your account, leave this group, leave the group, leaving the group, make this public, list public, profile public, visible to everyone, cannot be undone, can t be undone, can not be undone, are you sure
  wird storniert, wird geloscht, wird entfernt, werden geloscht, wird offentlich, konto schliessen, konto loschen, gruppe verlassen, fur alle sichtbar, nicht ruckgangig, kann nicht ruckgangig, sind sie sicher, bist du sicher
  sera annule, sera annulee, sera supprime, sera supprimee, sera retire, seront supprimes, sera public, supprimer votre, fermer votre compte, quitter le groupe, visible par tous, irreversible, etes vous sur
  sera cancelada, sera cancelado, se cancelara, se eliminara, sera eliminado, sera eliminada, se borrara, sera publico, eliminar tu, eliminar su, cerrar tu cuenta, salir del grupo, visible para todos, no se puede deshacer, esta seguro, estas seguro
`);

/** So much of a dialog is read. Of a longer one nobody knows all the words. */
const MOST = 8000;
const TOO_LONG = 'too long';
/** A calendar shows at least this many days. */
const MIN_DAYS = 14;

/** The parts around a control, from the inside to the outside. The first one that code can place counts. */
export function placeOf(around: readonly string[]): Place {
  for (const text of around) {
    const all = plainWords(text);
    if (all === null || text.length >= MOST) return 'unplaced';
    const days = new Set(all.filter((w) => /^\d{1,2}$/.test(w) && Number(w) >= 1 && Number(w) <= 31));
    const isNumber = (w: string): boolean => /^\d+$/.test(w);
    if (days.size >= MIN_DAYS && all.every((w) => isNumber(w) || DAYS.has(w) || BESIDE.has(w)))
      return 'calendar';
    if (all.some(isCounted) && all.every((w) => isOfCounting(w) || AGES.has(w) || BESIDE.has(w)))
      return 'travellers';
  }
  return 'unplaced';
}

/** What a dialog says that is more than choosing, line by line. */
export function bindsIn(text: string): string[] {
  const lines = text.split('\n').map(plainWords);
  // "Remove adult" beside "Add adult" counts travellers. Alone it may take somebody off a list.
  const counts = lines.some((n) => n?.some((w, i) => MORE.has(w) && isStepAt(n, i)) === true);
  const found = lines.flatMap((n) => {
    if (n === null) return ['unreadable'];
    // Buttons that stand in one line: "Cancel", "Done".
    if (isWhole(WAYS_OUT, n) || n.every((w) => BESIDE.has(w))) return [];
    const plain = withoutHarmless(counts ? n.map((w, i) => (isStepAt(n, i) ? '|' : w)) : n);
    return DOES_MORE.filter((p) => holds([p], plain)).map((p) => p.join(' '));
  });
  return [...new Set(text.length >= MOST ? [...found, TOO_LONG] : found)];
}
const MORE = words(
  `add, plus, increase, more, hinzufugen, erhohen, mehr, ajouter, augmenter, plus, anadir, agregar, aumentar, mas`,
);
/** Whether a word is that of a step, beside what is counted: "remove adult", "Erwachsene entfernen". */
const isStepAt = (n: readonly string[], i: number): boolean =>
  !isCounted(n[i] ?? '') &&
  [n.slice(i, i + 2), n.slice(i, i + 3), n.slice(Math.max(0, i - 1), i + 1)].some(isStepper);
function withoutHarmless(n: readonly string[]): string[] {
  const left: string[] = [];
  for (let i = 0; i < n.length;) {
    const hit = HARMLESS.find((p) => at(p, n, i));
    left.push(hit === undefined ? (n[i] ?? '') : '|');
    i += hit?.length ?? 1;
  }
  return left;
}

/** What a page without a dialog says of the owner's own things. */
export function stakesIn(text: string): string[] {
  const all = plainWords(text);
  if (all === null) return [];
  return AT_STAKE.filter((p) => holds([p], all)).map((p) => p.join(' '));
}
/** Every word of a calendar, for a button of a form that searches. */
export const isOfCalendar = (n: readonly string[]): boolean =>
  n.length > 0 && n.every((w) => /^\d+$/.test(w) || DAYS.has(w));
