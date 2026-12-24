import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  type ControlFacts,
  type FormOfControl,
  classify,
  isFree,
  paymentFacts,
} from '../../src/browser/classify.ts';
import { isSearch, plainWords } from '../../src/browser/write-words.ts';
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
