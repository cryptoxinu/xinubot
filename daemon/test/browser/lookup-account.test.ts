import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ControlFacts, classify } from '../../src/browser/classify.ts';
import { bindsIn, placeOf, stakesIn } from '../../src/browser/dialog-words.ts';
import { isPlaceToLook } from '../../src/browser/lookup-words.ts';
import { mayEndUnclear, refuseUnclear } from '../../src/tools/browser/payload.ts';
import { actOf, asks, control, page, search } from './controls.ts';

/** On a site where the owner is signed in, a lookup is only what is known as one. A press that nobody knows asks. */
const classOf = (name: string, o: Partial<ControlFacts> = {}): string =>
  classify(actOf('click'), control(name, { page: page(), isAccount: true, ...o }), null).class;
const names = (text: string): string[] => text.split(/[|\n]/).map((n) => n.trim());
const around = (...texts: string[]): Partial<ControlFacts> => ({
  ...{ standsIn: placeOf(texts), dialogSays: texts.flatMap(bindsIn) },
});
const DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1)).join(' ');
const CALENDAR = `Choose your dates\nMarch 2027\nMo Tu We Th Fr Sa Su\n${DAYS}\nCancel Done`;
const TRAVELLERS = 'Travellers\nAdults\n2\nRemove adult Add adult\nChildren\nAge 2 to 11\n0\nCancel\nDone';
/** The one button of a form for flights. */
const SEARCHES = { form: search({ submits: ['Search'] }) };

test('account.asks: a choice, a deed or a yes that no search holds is never looking something up', () => {
  const all =
    names(`Everyone|Friends only|Nobody|Delete details|Save details|Update details|Send details|View and accept
    Reset all settings|Clear all notifications|Show my profile to everyone|Show details to all|Share to all|Change role
    Confirm|OK|Yes|Accept|Done|Apply|Continue|Next|Clear all|Reset|Swap|Return|First class|Direct|Use points|Add adult
    Filter messages from them|Remove this traveller|Apply coupon|Select plan|View contract
    Alle|Details löschen|Details speichern|Alles zurücksetzen|Bestätigen|Weiter|Fertig|Rückgängig machen
    Tout le monde|Supprimer les détails|Voir et accepter|Confirmer|Continuer|Terminer
    Todos|Eliminar detalles|Ver y aceptar|Confirmar|Continuar|Listo`);
  const places: [string, Partial<ControlFacts>][] = [
    ['alone', {}],
    ['in a menu', { role: 'menuitem', tag: 'li', standsIn: 'unplaced' }],
    ['as an entry', { role: 'option', tag: 'li', standsIn: 'unplaced' }],
    ['as a mark in a menu', { role: 'menuitemradio', tag: 'li', standsIn: 'unplaced' }],
    ['in a dialog', { standsIn: 'unplaced' }],
    ['in a form of a dialog', { standsIn: 'unplaced', submits: true, form: search({ submits: ['Save'] }) }],
    ['in a dialog that shares', { ...around('Share this search\nDone'), ...SEARCHES }],
  ];
  for (const [where, o] of places)
    for (const n of all) {
      const found = classOf(n, o);
      assert.ok(!['read', 'lookup'].includes(found), `${n} ${where}: ${found}`);
    }
});

test('account.looks: what belongs to a search stays looking something up', () => {
  const anywhere =
    names(`Search|Search flights|Find flights|Compare prices|Sort by price|Filters|Filter by airline
    Apply filters|Clear all filters|Show more results|Show 20 more results|Load more|Choose flight|Select flight LX 318|View deal
    Flight details|View details|Show results|Apply promo code|Flüge suchen|Flug auswählen|Angebot ansehen|Mehr anzeigen
    Rechercher|Choisir ce vol|Voir l'offre|Buscar|Ver oferta|Ordenar por precio`);
  for (const n of anywhere) assert.equal(classOf(n), 'lookup', n);
  // The same words that ask everywhere else.
  for (const n of names('Next|Continue|Clear all|Reset|Swap|Round trip|First class|Direct|Add adult|Weiter'))
    assert.equal(classOf(n, SEARCHES), n === 'Add adult' ? 'read' : 'lookup', n);
  const entry = { role: 'option', tag: 'li' };
  for (const n of ['Cheapest', 'Non-stop only', 'Price low to high'])
    assert.equal(classOf(n, { ...entry, standsIn: 'unplaced' }), 'lookup', n);
  for (const n of ['Business class', 'Round trip', '1 bag'])
    assert.equal(classOf(n, { ...entry, standsIn: 'unplaced', ...SEARCHES }), 'read', n);
  assert.equal(classOf('Zurich (ZRH)', { ...entry, standsIn: 'unplaced', isOfSearchField: true }), 'lookup');
  assert.equal(classOf('2 adults', { ...entry, ...around(TRAVELLERS) }), 'lookup');
  for (const n of ['Done', 'Apply', 'OK', 'Confirm'])
    for (const t of [CALENDAR, TRAVELLERS]) assert.equal(classOf(n, around(t)), 'lookup', `${n} in ${t}`);
});

test('dialog.meaning: "Confirm" and "Continue" say yes to their dialog, on a public page too', () => {
  for (const [text, name] of [
    ['Remove this traveller?\nCancel Confirm', 'Confirm'],
    ['Remove guest?\nConfirm', 'Confirm'],
    ['Cancel 2 rooms?\nConfirm', 'Confirm'],
    ['Make your list public?\nOK', 'OK'],
    ['Your booking will be cancelled.\nContinue', 'Continue'],
    ['Leave this group?\nYes', 'Yes'],
    ['Share with everyone\nDone', 'Done'],
    ['Reise stornieren?\nWeiter', 'Weiter'],
    ['Supprimer ce voyageur ?\nConfirmer', 'Confirmer'],
    ['¿Eliminar este viajero?\nConfirmar', 'Confirmar'],
    [`${CALENDAR}\nDelete event`, 'Done'],
  ] as const)
    for (const isAccount of [true, false])
      for (const o of [{}, SEARCHES]) {
        const found = classOf(name, { ...around(text), ...o, isAccount });
        assert.ok(!['read', 'lookup'].includes(found), `${name} in ${text}: ${found}`);
      }
  // A text of which code knows only a part: "Confirm" asks, and "Done" ends a choice where nobody is signed in.
  const strange = around('Price alerts for this route\nDone\nConfirm');
  assert.equal(classOf('Confirm', { ...strange, isAccount: false }), 'write');
  assert.equal(classOf('Done', { ...strange, isAccount: false }), 'lookup');
  assert.equal(classOf('Done', strange), 'write');
  // A page without a dialog can say it as well.
  const next = (o: Parameters<typeof page>[0]): string => classOf('Continue', { ...SEARCHES, page: page(o) });
  assert.equal(next({}), 'lookup');
  assert.equal(next({ stakes: stakesIn('Step 2. Your account will be closed on Friday.') }), 'write');
  // A mail address that stands in a field goes with the press, inside a form or beside it (U-6).
  assert.equal(next({ mail: 1 }), 'write');
  assert.notEqual(classOf('Continue', { page: page({ mail: 1 }), isAccount: false }), 'lookup');
  assert.equal(classOf('Continue', { page: page(), isAccount: false }), 'lookup');
});

test('dialog.place: a calendar and a count of travellers are known by every word, and one more makes them unknown', () => {
  assert.equal(placeOf([CALENDAR]), 'calendar');
  assert.equal(placeOf([TRAVELLERS]), 'travellers');
  assert.deepEqual([bindsIn(CALENDAR), bindsIn(TRAVELLERS)], [[], []]);
  assert.equal(
    placeOf([`Reisedaten\nMärz 2027\nMo Di Mi Do Fr Sa So\n${DAYS}\nAbbrechen Übernehmen`]),
    'calendar',
  );
  assert.equal(placeOf(['Voyageurs\nAdultes\n1\nEnfants\n0\nTerminer']), 'travellers');
  assert.equal(placeOf(['Viajeros\nAdultos\n1\nNiños\n0\nListo']), 'travellers');
  // The list inside, and the dialog around it.
  assert.equal(placeOf(['Economy Business', TRAVELLERS]), 'travellers');
  for (const t of [
    '',
    'Done',
    `${CALENDAR}\nDelete event`,
    'Invite guests\nAdults\n2\nDone',
    'March 1 2 3 4\nDone',
    `${CALENDAR}${' 1'.repeat(4000)}`,
  ])
    assert.equal(placeOf([t]), 'unplaced', t.slice(0, 60));
  assert.deepEqual(stakesIn('12 flights from Zurich to Rome. Free cancellation. Remove filters.'), []);
  for (const t of [
    'Are you sure?',
    'Diese Gruppe verlassen',
    'Dies wird gelöscht',
    'Sera supprimé',
    'No se puede deshacer',
  ])
    assert.notDeepEqual([...stakesIn(t), ...bindsIn(t)], [], t);
});

test('dialog.field: the list under a field for a place belongs to a search, and one under "Share to" does not', () => {
  const field = (label: string): boolean =>
    isPlaceToLook({ ...{ label, own: '', token: '', type: 'text' }, isTyped: false, isFilled: false });
  for (const l of names(
    'Where to?|Origin|Flying from|Destination|From airport|City or airport|Pick-up location or airport|Reiseziel|Abflughafen|Aéroport de départ|Aeropuerto de origen',
  ))
    assert.equal(field(l), true, l);
  for (const l of names(
    'To|From|Share to|Send to|Search|Search people|Where do you live|Your home airport|Country|Assign to|Name|An',
  ))
    assert.equal(field(l), false, l);
});

test('act.unclear: only a press that looks something up may end without an answer', () => {
  const of = (is: string) => ({ target: { class: is } });
  assert.deepEqual(
    [
      mayEndUnclear('act', of('lookup')),
      mayEndUnclear('act', of('write')),
      mayEndUnclear('act', of('unclassified')),
      mayEndUnclear('download', of('lookup')),
      mayEndUnclear('act', undefined),
    ],
    [true, false, false, false, false],
  );
  for (const is of ['write', 'unclassified'])
    assert.throws(
      () => refuseUnclear('unverified', 'act', of(is)),
      (e: unknown) => (e as { details?: { applied?: unknown } }).details?.applied === 'unknown',
      is,
    );
  // A text stands in its field, a lookup is made again, and what the page answered is known.
  for (const [outcome, is] of [
    ['unverified', 'lookup'],
    ['unverified', 'read'],
    ['navigated', 'write'],
    ['no_change', 'write'],
  ] as const)
    assert.doesNotThrow(() => refuseUnclear(outcome, 'act', of(is)));
  assert.doesNotThrow(() => refuseUnclear('unverified', 'act', undefined));
});

test('account.fields: a form that asks for more than a search is none, whatever its button says', () => {
  for (const o of [{ contact: 1 }, { mail: 1 }, { long: 1 }, { file: 1 }])
    assert.equal(
      classOf('Clear all', { form: search({ submits: ['Search'], asks: asks(o) }) }),
      'write',
      JSON.stringify(o),
    );
  assert.equal(classOf('Clear all', { form: search({ submits: ['Search', 'Save'] }) }), 'write');
});
