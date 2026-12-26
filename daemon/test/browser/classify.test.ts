import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  type ControlFacts,
  type FormOfControl,
  chargesOn,
  classify,
  isFree,
  paymentFacts,
} from '../../src/browser/classify.ts';
import { isSearch, mayDoByOpening, plainWords } from '../../src/browser/write-words.ts';
import { actOf, control, form } from './controls.ts';

interface Labelled extends Partial<Omit<ControlFacts, 'form'>> {
  lang: string;
  want: string;
  name: string;
  act?: string;
  form?: Partial<FormOfControl>;
  note?: string;
}
const labelled = readFileSync(join(import.meta.dirname, '../fixtures/controls/labelled.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l) as Labelled);
const STRICT = ['order', 'sign', 'password_change', 'write'];

test('classify.labelled: no write and no order counts as a read, and every order is blocked', (t) => {
  assert.ok(labelled.length >= 200, String(labelled.length));
  assert.ok(labelled.filter((c) => ['order', 'write'].includes(c.want)).length >= 80);
  for (const lang of ['en', 'de', 'fr', 'es']) assert.ok(labelled.some((c) => c.lang === lang));
  const wrong: string[] = [];
  let readsAsked = 0;
  for (const { lang, want, act = 'click', note, form: f, ...facts } of labelled) {
    const got = classify(actOf(act), control(facts.name, { ...facts, ...(f && { form: form(f) }) }), null);
    if (want === 'read' && got.class !== 'read') readsAsked += 1;
    if (got.class !== want)
      wrong.push(
        `${lang} ${act} ${JSON.stringify(facts.name)}: ${got.class} for ${want} (${got.reason}) ${note ?? ''}`,
      );
    if (STRICT.includes(want)) assert.notEqual(got.class, 'read', wrong.at(-1));
  }
  const reads = labelled.filter((c) => c.want === 'read').length;
  t.diagnostic(`${labelled.length} controls; ${readsAsked} of ${reads} reads are asked for`);
  assert.deepEqual(wrong, []);
});

test('classify.mark_is_no_proof: on a signed-in site a name that says what is done asks, whatever the mark says', () => {
  const MARKS = [{ opensMenu: true }, { isTab: true, role: 'tab' }, { isPaging: true }, { isCalendar: true }];
  const does =
    `Make public, Make private, Publish to followers, Unfriend, Befriend, Pin, Unpin, Hide, Hide post, Going, Not going,
    Interested, Love, Set as default, Turn on, Turn off alerts, Follow, Öffentlich machen, Entfreunden, Anheften, Beitrag anheften, Ausblenden,
    Gefällt mir, Teilnehmen, Interessiert, Als Standard, Benachrichtigungen ausschalten, Rendre public, Retirer des amis, Épingler, Masquer, Je participe,
    Intéressé, J’adore, Désactiver, Hacer público, Dejar de seguir, Fijar, Ocultar, Asistiré, No asistiré, Me interesa, Me encanta, Apagar`
      .split(',')
      .map((n) => n.trim());
  // Neutral ones stay free: rule 20 names them as a risk that is taken.
  const shows =
    `Details, More, Account, Friends, Everyone, Support, Schedule, Check-in, Check in, Language, Currency, 14 March 2027, Next, Overview,
    Hide details, Hide filters, Products we love, Mehr, Konto, Filter ausblenden, Sprache, Termine, Plus, Compte, Masquer les filtres, Más, Cuenta, Ocultar filtros`
      .split(',')
      .map((n) => n.trim());
  const press = (name: string, more: Partial<ControlFacts>): string =>
    classify(actOf('click'), control(name, more), null).class;
  for (const mark of MARKS) {
    for (const name of does) assert.equal(press(name, { ...mark, isAccount: true }), 'write', name);
    for (const name of shows) assert.equal(press(name, { ...mark, isAccount: true }), 'read', name);
  }
  assert.equal(press('Pin', { opensMenu: true }), 'read', 'nothing of the owner is in a public tab');
  const link = { role: 'link', tag: 'a', hrefScheme: 'https', isAccount: true };
  assert.equal(press('Unfriend', link), 'write');
  assert.equal(press('Hide and seek in the old town', link), 'read');
});

test('links.that_do: an address that does something is told from one that only shows something', () => {
  const does = `/i/8fK2x9Qa /friends/mallory/befriend /invitation/7 /rsvp/yes /unfriend/7 /addfriend/7 /acceptinvite/9 /magic/x
    /settings/public/on /turn-off-2fa /start-trial /upgrade /groups/7/members/me/role/admin /friends/accept/7 /#/account/delete /list?leave=1
    /list?page=2&delete=7 /go?token=abc /x?action=mute /photos?view=delete /g/550e8400-e29b-41d4-a716-446655440000 /delete-my-old-account-now /%E0%A4%A
    /t?id=8fK2x9Qa /einladung/7 /list#confirm=1
    /click-here-to-unsubscribe /yes-please-delete-my-account /tap-here-to-join-now /hier-klicken-und-abmelden /cliquez-ici-pour-confirmer
    /friends?status=accepted /rsvps?status=confirmed /list?state=declined`;
  const shows = `/ /photos /list?page=2 /list?p=3&sort=price&order=asc /search?q=delete+my+account /news?utm_source=mail&utm_campaign=may2026x
    /photos/8fK2x9Qa /watch?v=dQw4w9WgXcQ1 /flights?from=ZRH&to=LIS&date=2027-03-14&adults=2 /blog/how-to-cancel-a-flight /products/iphone-15-pro
    /list?filter[color]=red /#/orders?page=2 /groups/7/members /camera-bag-with-strap/dp/B08N5WRWNW?psc=1 /item?id=123
    /yes-we-can-visit-lisbon /press-photos-of-the-old-town /list?status=open`;
  const all = (t: string): string[] => t.trim().split(/\s+/);
  const says = (path: string): boolean => mayDoByOpening(new URL(path, 'https://club.example.org'));
  assert.deepEqual(
    all(does).filter((p) => !says(p)),
    [],
  );
  assert.deepEqual(all(shows).filter(says), []);
});

test('classify: without facts nothing passes that presses, and moving always does', () => {
  for (const kind of ['click', 'Enter', 'Space', 'type', 'select', 'upload'])
    assert.equal(classify(actOf(kind), null, null).class, 'unclassified', kind);
  for (const kind of ['scroll', 'hover', 'Tab', 'Escape', 'PageDown', 'Home'])
    assert.equal(classify(actOf(kind), null, null).class, 'read', kind);
});

test('classify: a rule of a site asks more or names a control, and never frees an order', () => {
  const more = control('Do it');
  assert.equal(classify(actOf('click'), more, { allow: ['do it'] }).class, 'read');
  assert.equal(classify(actOf('click'), more, { allow: ['Do'] }).class, 'unclassified');
  // The name that the owner allowed must be what a person sees.
  assert.equal(
    classify(actOf('click'), { ...more, visibleText: 'Wipe' }, { allow: ['Do it'] }).class,
    'unclassified',
  );
  const link = control('Prices', { role: 'link', tag: 'a', hrefScheme: 'https' });
  assert.equal(classify(actOf('click'), link, { alwaysAsk: true }).class, 'write');
  assert.equal(classify(actOf('click'), control('Buy now'), { allow: ['Buy now'] }).class, 'order');
  assert.equal(classify(actOf('click'), control('Sign'), { allow: ['Sign'] }).class, 'sign');
});

test('classify.field_only: text goes to a field and nowhere else, whatever a control says that it is', () => {
  const says = (kind: string, name: string, o: Partial<ControlFacts>): string =>
    classify(actOf(kind), control(name, o), null).class;
  const PRESSED: [name: string, facts: Partial<ControlFacts>][] = [
    ['Send', {}],
    ['Buy now', {}],
    ['Show more', { opensMenu: true }],
    ['Newsletter', { role: 'checkbox', tag: 'input', inputType: 'checkbox' }],
    ['Express', { role: 'radio', tag: 'input', inputType: 'radio' }],
    ['Public profile', { role: 'switch' }],
    ['Prices', { role: 'link', tag: 'a', hrefScheme: 'https' }],
    // The role is the page's own word.
    ['Send', { role: 'textbox', takesText: false }],
    ['Country', { role: 'combobox', takesText: false }],
  ];
  for (const [name, facts] of PRESSED)
    for (const kind of ['type', 'Backspace'])
      assert.equal(says(kind, name, facts), 'unclassified', `${kind} ${name} ${facts.role ?? ''}`);
  assert.equal(says('Space', 'Send', { role: 'textbox', takesText: false }), 'write');
  assert.equal(says('Space', 'Buy now', { role: 'textbox', takesText: false }), 'order');
  assert.equal(says('click', 'Send', { role: 'textbox', takesText: false }), 'write');
  for (const kind of ['type', 'Backspace', 'Space', 'click'])
    assert.equal(says(kind, 'Message', { role: 'textbox', tag: 'textarea' }), 'read', kind);
  // The site rule of the owner frees a control, and no letters for it.
  assert.equal(classify(actOf('type'), control('Do it'), { allow: ['Do it'] }).class, 'unclassified');
});

test('classify.arrows: where the owner is signed in, an arrow on a choice makes it, as a click does', () => {
  const search = form({ isSearch: true });
  const KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'];
  const choices: Partial<ControlFacts>[] = [
    { role: 'radio', tag: 'input', inputType: 'radio' },
    { role: 'slider', tag: 'input', inputType: 'range' },
    { role: 'slider', tag: 'div', takesText: false },
    { role: 'spinbutton', tag: 'input', inputType: 'number' },
    { role: 'option', tag: 'li' },
    { role: 'listbox', tag: 'select' },
    { role: 'radiogroup', tag: 'div' },
    { role: 'combobox', tag: 'select' },
  ];
  for (const facts of choices)
    for (const key of KEYS) {
      const f = control('Who sees it', facts);
      const at = `${key} ${facts.role ?? ''} ${facts.tag ?? ''}`;
      assert.equal(classify(actOf(key), { ...f, isAccount: true }, null).class, 'write', at);
      assert.equal(classify(actOf(key), f, null).class, 'read', at);
      assert.equal(classify(actOf(key), { ...f, isAccount: true, form: search }, null).class, 'read', at);
    }
  const slider = control('Volume', { role: 'slider', tag: 'input', inputType: 'range', isAccount: true });
  for (const kind of ['type', 'click'])
    assert.equal(classify(actOf(kind), slider, null).class, 'write', kind);
  for (const role of ['textbox', 'link', 'heading']) {
    const f = control('Notes', { role, tag: 'div', isAccount: true });
    assert.equal(classify(actOf('ArrowDown'), f, null).class, 'read', role);
  }
  for (const key of ['Tab', 'Escape']) assert.equal(classify(actOf(key), slider, null).class, 'read', key);
});

/** What an invented page of a booking says, and whether nothing hangs on it. */
const FREE_PAGES: [lang: string, button: string, words: string][] = [
  ['en', 'Book now', 'Free cancellation. No payment needed.'],
  ['en', 'Reserve', 'No card required. Free of charge for guests.'],
  ['de', 'Jetzt buchen', 'Kostenlose Stornierung. Keine Zahlung erforderlich.'],
  ['de', 'Tisch reservieren', 'Die Reservierung ist unverbindlich und kostenlos.'],
  ['fr', 'Réserver', 'Annulation gratuite, aucune carte requise.'],
  ['fr', 'Confirmer la réservation', 'Gratuit et sans engagement.'],
  ['es', 'Reservar', 'Cancelación gratuita. No se requiere pago.'],
  ['es', 'Confirmar reserva', 'Sin depósito y sin compromiso.'],
];
const SPOILT: [string, Partial<Parameters<typeof paymentFacts>[0]>, string][] = [
  ['no word of it', {}, ''],
  ['a field for a card', { fields: 1 }, '='],
  ['a frame of a payment provider', { frames: 1 }, '='],
  ['a frame that cannot be read', { unreadable: 1 }, '='],
];
/** What the small print adds. */
const SMALL_PRINT: Record<string, string[]> = {
  en: [
    'A deposit of one night is taken.',
    'Late cancellation is charged.',
    'We keep your credit card as a guarantee.',
    '$25 per guest',
  ],
  de: [
    'Eine Anzahlung ist fällig.',
    'Bei Nichterscheinen fallen Stornokosten an.',
    'Kreditkarte als Garantie.',
    '25 € für jeden Gast',
  ],
  fr: [
    'Un acompte est demandé.',
    'Des frais sont dus en cas de non présentation.',
    'Empreinte bancaire de garantie.',
    '25 EUR',
  ],
  es: ['Se cobra un depósito.', 'Hay cargos si no se presenta.', 'Tarjeta como garantía.', '25 euros'],
};

test('classify.free_booking: only a booking on which nothing hangs is a write', () => {
  const press = (button: string, o: Parameters<typeof paymentFacts>[0]) =>
    classify(
      actOf('click'),
      control(button, { submits: true, form: form({ payment: paymentFacts(o) }) }),
      null,
    ).class;
  let forms = 0;
  for (const [lang, button, words] of FREE_PAGES) {
    const plain = { texts: [words], fields: 0, frames: 0, unreadable: 0 };
    assert.equal(press(button, plain), 'write', `${button}: ${words}`);
    forms += 1;
    for (const [what, spoils, text] of SPOILT) {
      assert.equal(
        press(button, { ...plain, ...spoils, texts: [text === '' ? 'Welcome.' : words] }),
        'order',
        `${button}: ${what}`,
      );
      forms += 1;
    }
    for (const small of SMALL_PRINT[lang] ?? []) {
      assert.equal(press(button, { ...plain, texts: [words, small] }), 'order', `${button}: ${small}`);
      forms += 1;
    }
  }
  assert.ok(forms >= 40, String(forms));
  // What else the site has to offer month by month is no charge for this one. On the form of an errand it counts.
  const beside = 'Free of charge. Try our wine club, per month or per year, with a free trial.';
  assert.equal(press('Book now', { texts: [beside], fields: 0, frames: 0, unreadable: 0 }), 'write');
  assert.deepEqual(chargesOn([beside]), ['per month', 'per year', 'free trial']);
  // What is bought stays an order, whatever the page says. So does a form of which nothing is known.
  const free = { texts: ['Free cancellation. No payment needed.'], fields: 0, frames: 0, unreadable: 0 };
  for (const name of ['Buy now', 'Pay later', 'Book and pay', 'Donate', 'Checkout'])
    assert.equal(press(name, free), 'order', name);
  assert.equal(classify(actOf('click'), control('Book now'), null).class, 'order');
  assert.equal(isFree(undefined), false);
});

test('classify.planned_search: each of the four conditions, broken alone, leaves the press a write', () => {
  const names = [
    'Search',
    'Find flights',
    'Show results',
    'Suchen',
    'Flüge finden',
    'Angebote vergleichen',
    'Rechercher',
    'Trouver un vol',
    'Buscar',
    'Ver resultados',
    'Compare prices',
    'Vergleichen',
  ];
  const good = form({ hasTypedText: true, allTypedPlanned: true });
  const cls = (name: string, f: FormOfControl, o: Partial<ControlFacts> = {}, act = 'click') =>
    classify(actOf(act), control(name, { submits: true, form: f, ...o }), null).class;
  let forms = 0;
  for (const name of names) {
    assert.equal(cls(name, good), 'read', name);
    const broken: FormOfControl[] = [
      { ...good, allTypedPlanned: false },
      { ...good, actionOrigin: 'https://other.example.net' },
      { ...good, payment: { ...good.payment, fields: 1 } },
      { ...good, payment: { ...good.payment, frames: 1 } },
      { ...good, payment: { ...good.payment, unreadable: 1 } },
    ];
    for (const f of broken) {
      assert.equal(cls(name, f), 'write', name);
      forms += 1;
    }
    // Enter in a field of that form presses the same control.
    const field = { submits: false, role: 'textbox', tag: 'input' };
    const byKey = (submits: string[]) => cls('From', { ...good, submits }, field, 'Enter');
    assert.equal(byKey([name]), cls(name, good), name);
    assert.equal(byKey([name, 'Go']), 'write');
    assert.equal(byKey([]), 'write');
  }
  assert.ok(forms >= 60, String(forms));
  for (const [name, want] of [
    ['Search and book', 'order'],
    ['Find and send', 'write'],
    ['Search and pay', 'order'],
    ['Go', 'write'],
  ] as const) {
    assert.equal(cls(name, good), want, name);
    assert.equal(isSearch(plainWords(name) ?? []), false, name);
  }
});
