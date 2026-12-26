import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ControlFacts, type FormOfControl, classify } from '../../src/browser/classify.ts';
import { actsByPath, commitsIn, kindOf } from '../../src/browser/lookup-words.ts';
import type { PageFacts } from '../../src/browser/lookup.ts';
import { wordInBlocks } from '../../src/browser/said-of-sites.ts';
import { mainOf, withAddress } from '../../src/policy/errand-names.ts';
import { actOf, asks, control, form, page, search } from './controls.ts';

const classOf = (name: string, o: Partial<ControlFacts> = {}, act = 'click'): string =>
  classify(actOf(act), control(name, { page: page(), ...o }), null).class;

test('lookup.names: a search, a step, a sort, a filter and a result look something up, in four languages', () => {
  const inForm = { submits: true, form: search() };
  const names =
    `Search flights|Find|Show results|Compare prices|Next|Continue|Apply filters|Sort by price|Load more|Show 20 more results
    Suchen|Flüge finden|Weiter|Sortieren nach Preis|Mehr anzeigen|Flug auswählen|Rechercher|Suivant|Continuer|Trier par prix|Voir plus|Choisir
    Buscar|Siguiente|Continuar|Ordenar por precio|Ver más|Seleccionar|Select|Choose flight|View deal|Flight details`
      .split(/[|\n]/)
      .map((n) => n.trim());
  for (const n of names) assert.equal(classOf(n, inForm), 'lookup', n);
  // Enter in a field presses the one button of the form, and a form of two buttons is judged by both.
  const field = { role: 'textbox', tag: 'input' };
  assert.equal(classOf('From', { ...field, form: search({ submits: ['Search'] }) }, 'Enter'), 'lookup');
  assert.equal(
    classOf('From', { ...field, form: search({ submits: ['Search', 'Send'] }) }, 'Enter'),
    'write',
  );
  assert.equal(classOf('From', { ...field, form: search({ submits: [] }) }, 'Enter'), 'write');
  // A button that says it is a field is pressed itself.
  const says = { role: 'textbox', takesText: false, form: search({ submits: ['Search'] }) };
  assert.notEqual(classOf('Delete all', says, 'Enter'), 'lookup');
  // A button of a page that draws its form by itself.
  assert.equal(classOf('Search', { tag: 'fli-button' }), 'lookup');
  assert.equal(classOf('Do it', { tag: 'fli-button' }), 'unclassified');
});

test('lookup.never: what binds, sends, pays or says who the owner is stays a question', () => {
  const press = (
    n: string,
    f: Partial<FormOfControl> = {},
    p: Partial<PageFacts> = {},
    o: Partial<ControlFacts> = {},
  ) => classOf(n, { submits: true, form: search(f), page: page(p), ...o });
  for (const n of 'Send|Submit|Save|Accept|I agree|Add to cart|Create account|Post|Delete|Upload|Subscribe|Go'.split(
    '|',
  ))
    assert.notEqual(press(n), 'lookup', n);
  for (const n of 'Book|Book now|Reserve|Buy|Pay|Checkout|Continue to payment|Search and book|Buchen|Réserver|Reservar'.split(
    '|',
  ))
    assert.ok(['order', 'write'].includes(press(n)), n);
  const other = 'https://other.example.net';
  // Each alone turns every one of these into a question.
  for (const n of ['Search', 'Continue', 'Select', 'Apply filters'])
    for (const f of [
      { asks: asks({ long: 1 }) },
      { asks: asks({ contact: 1 }) },
      { asks: asks({ mail: 1 }) },
      { asks: asks({ file: 1 }) },
      ...['/comment', '/post_review', '/checkout/next', '/orders', '/account/address', '/sendMessage'].map(
        (actionPath) => ({ actionPath }),
      ),
      { actionOrigin: other },
      { passwordFields: 1 },
    ])
      assert.equal(press(n, f), 'write', `${n} ${JSON.stringify(f)}`);
  for (const n of ['Search', 'Continue', 'Select'])
    for (const p of [{ drafts: 1 }, { hasUnread: true }]) assert.equal(press(n, {}, p), 'write', n);
  // Somewhere on the page it asks who the owner is, or says what the press means: then no step and no choice.
  for (const p of [{ contact: 1 }, { payment: 1 }, { commits: ['card ending'] }]) {
    for (const n of ['Next', 'Continue', 'Weiter', 'Select', 'View deal'])
      assert.equal(press(n, {}, p), 'write', n);
    assert.equal(press('Search', {}, p), 'lookup');
  }
  // Where the owner is signed in, a sum is enough.
  assert.equal(press('Continue', {}, { sums: ['total'] }), 'lookup');
  assert.equal(press('Continue', {}, { sums: ['total'] }, { isAccount: true }), 'write');
  // Without a form nobody can say what goes with the press.
  assert.notEqual(classOf('Search', { page: page({ contact: 1 }) }), 'lookup');
  for (const n of 'Choose this plan|Select membership|Choose as default|Select payment method|Select seats|Abo wählen'.split(
    '|',
  ))
    assert.notEqual(press(n), 'lookup', n);
  // A site where the owner wants to be asked, and a control of which nobody read the page.
  assert.equal(
    classify(actOf('click'), control('Search', { submits: true, form: search(), page: page() }), {
      alwaysAsk: true,
    }).class,
    'write',
  );
  assert.equal(
    classify(actOf('click'), control('Search', { submits: true, form: search() }), null).class,
    'write',
  );
});

test('lookup.choices: a filter is a read in public and a lookup in an account, and any other setting there asks', () => {
  const box = { role: 'checkbox', tag: 'input', inputType: 'checkbox' };
  for (const n of [
    'Non-stop only',
    '1 stop',
    'Free cancellation',
    'Nur Direktflüge',
    'Vols directs',
    'Sin escalas',
  ]) {
    assert.equal(classOf(n, box), 'read', n);
    assert.equal(classOf(n, { ...box, isAccount: true }), 'lookup', n);
  }
  // The same word says how somebody wants to be written to or paid, so in an account only a search makes it a filter.
  assert.equal(classOf('Direct', box), 'read');
  assert.equal(classOf('Direct', { ...box, isAccount: true }), 'write');
  assert.equal(classOf('Send me offers', { ...box, form: search() }), 'write');
  assert.equal(classOf('Share my trips', { ...box, isAccount: true }), 'write');
  const day = { role: 'option', tag: 'div', isAccount: true };
  assert.equal(classOf('2 adults', { ...day, standsIn: 'travellers' }), 'lookup');
  // By an arrow as by a click: the slider of a filter asks nothing, and one that stands alone does.
  const slider = { role: 'slider', tag: 'input', inputType: 'range', isAccount: true };
  for (const kind of ['ArrowRight', 'type', 'click']) {
    assert.equal(classOf('Price up to', { ...slider, isOfFilter: true }, kind), 'lookup', kind);
    assert.equal(classOf('Volume', slider, kind), 'write', kind);
  }
  assert.equal(classOf('2 adults', { ...day, standsIn: 'unplaced' }), 'write');
  assert.equal(classOf('2 adults', day), 'write');
  assert.equal(classOf('Done', { standsIn: 'unplaced', form: form({ hasTypedText: true }) }), 'lookup');
  assert.equal(classOf('Done', { form: form({ hasTypedText: true }) }), 'write');
  // A code in a form of its own, and the same word in an application.
  const code = search({ asks: asks({ code: 1, plain: 0 }), actionPath: '/trip' });
  assert.equal(classOf('Apply', { submits: true, form: code }), 'lookup');
  assert.equal(classOf('Apply', { submits: true, form: search() }), 'write');
  assert.equal(classOf('Apply promo code', { submits: true, form: search() }), 'lookup');
});

test('lookup.fields: what a field asks for is read from its words, its token and its kind', () => {
  const kind = (label: string, o: { own?: string; token?: string; type?: string } = {}): string =>
    kindOf({ ...{ label, own: '', token: '', type: 'text' }, ...o });
  for (const l of 'From|Where to?|Departure|City|Address, airport or city|Zip code|Ankunft|Reiseziel|Destination|Ciudad|Price up to|Hotel name'.split(
    '|',
  ))
    assert.equal(kind(l), 'plain', l);
  for (const l of 'Name|First name|Your address|Home address (city)|Address|Phone|Date of birth|Passport number|Vorname|Straße|Geburtsdatum|Prénom|Téléphone|Dirección|Apellidos|Teléfono'.split(
    '|',
  ))
    assert.equal(kind(l), 'contact', l);
  assert.equal(kind('', { own: 'firstName' }), 'contact');
  assert.equal(kind('Where', { token: 'street-address' }), 'contact');
  assert.equal(kind('Call me', { type: 'tel' }), 'contact');
  assert.equal(kind('Stay informed', { type: 'email' }), 'mail');
  assert.equal(kind('Search', { own: 'comment' }), 'plain');
  assert.equal(kind('Say something', { own: 'comment' }), 'long');
  assert.equal(kind('Say something', { type: 'textarea' }), 'long');
  for (const l of ['Promo code', 'Corporate code', 'Firmencode', 'Gutscheincode', 'Code promo'])
    assert.equal(kind(l), 'code', l);
  // Text of a field that asks for nothing of the owner counts to the search.
  const typed = (asksFor: ControlFacts['asksFor'], site: { alwaysAsk?: boolean } | null = null): unknown =>
    classify(
      actOf('type'),
      control('From', {
        role: 'textbox',
        tag: 'input',
        page: page(),
        ...(asksFor === undefined ? {} : { asksFor }),
      }),
      site,
    ).fillsSearch;
  assert.deepEqual(
    [
      typed('plain'),
      typed('code'),
      typed('contact'),
      typed('mail'),
      typed('long'),
      typed(undefined),
      typed('plain', { alwaysAsk: true }),
    ],
    [true, true, undefined, undefined, undefined, undefined, undefined],
  );
});

test('lookup.words: what binds is found in a text, and what acts in an address', () => {
  for (const t of [
    'By continuing, you agree to the fare rules',
    'Your card ending 0002 will be charged $310',
    'Ihre gespeicherte Karte wird belastet',
    'Votre commande',
    'Se cobrará el importe',
  ])
    assert.notDeepEqual(commitsIn(t), [], t);
  assert.deepEqual(
    commitsIn('12 flights from Zurich to Rome. From 89 francs. Payment methods. About us'),
    [],
  );
  for (const p of ['/comment', '/post-comment', '/api/sendMessage', '/checkout', '/%E0%A4%A'])
    assert.ok(actsByPath(p), p);
  for (const p of ['/', '/search', '/flights/results', '/booking/search', '/flightSearch.action'])
    assert.ok(!actsByPath(p), p);
});

const word = (text: string, origin: string) =>
  wordInBlocks([{ type: 'text', text, inputKind: 'typed' }], origin, withAddress);

test('lookup.named: a site is named by its address or by its name as a place to look, and never by an everyday word', () => {
  const google = 'https://www.google.com';
  const wrong: string[] = [];
  const says = (text: string, origin: string, is: ReturnType<typeof word>): void => {
    const said = word(text, origin);
    if (said !== is) wrong.push(`${text} (${origin}): ${said}`);
  };
  for (const [text, origin] of [
    ['Look at Google Flights as well', google],
    ['Check award fares on kayak.com', 'https://www.kayak.com'],
    ['Check Kayak, Expedia and Google Flights', google],
    ['check kayak, expedia and google flights', 'https://www.expedia.com'],
    ['Search on Rocket Miles for a room', 'https://www.rocketmiles.com'],
    ['Log in to United and look for seats', 'https://book.united.com'],
    ['Vergleiche Preise bei Sixt', 'https://www.sixt.de'],
    ['Cherche sur Opodo', 'https://www.opodo.fr'],
    ['Busca en Iberia', 'https://www.iberia.com'],
    ['go through kayak.com', 'https://flights.kayak.com'],
    ['Go to Kayak, then Expedia', 'https://www.kayak.com'],
    ['Have a look at Kayak.', 'https://www.kayak.com'],
    ['Check Kayak! It is cheap.', 'https://www.kayak.com'],
    ['Find a hotel in Lisbon on lisbon.com', 'https://lisbon.com'],
  ] as const)
    says(text, origin, 'names');
  for (const [text, origin] of [
    ['Compare hotels near the beach', 'https://hotels.com'],
    ['Look at rental cars', 'https://www.rentalcars.com'],
    ['Fly on Monday', 'https://monday.com'],
    ['Kayak trips are fun', 'https://www.kayak.com'],
    ['Look at Google Flights', 'https://sites.google.com'],
    ['Look at Google Flights', 'https://google.evil.net'],
    ['Look at Google Flights', 'https://google.cm'],
    ['Look at Google Flights', 'https://www.google.com:8443'],
    ['Check Kayak', 'https://kayak.example-prices.com'],
    ['Check blogspot.com', 'https://evil.blogspot.com'],
    // A town, whether code knows it or not, and what stands beside it in the same list (U-4).
    ['Find a hotel in Lisbon', 'https://lisbon.com'],
    ['Compare hotels in Rome, Lisbon and Zermatt', 'https://www.zermatt.com'],
    ['Find flights from Aldertown with a stop in Birchport', 'https://www.aldertown.com'],
    ['Find flights from Aldertown with a stop in Birchport', 'https://www.birchport.com'],
    ['Compare hotels, Aldertown, three nights', 'https://www.aldertown.com'],
    ['We go to Aldertown on Friday', 'https://www.aldertown.com'],
    ['Check Kayak for Aldertown, Birchport', 'https://www.birchport.com'],
    ['Hotels on Mallorca, please', 'https://www.mallorca.com'],
    ['Zimmer in Aldertown', 'https://www.aldertown.com'],
    ['Busca un hotel en Aldertown', 'https://www.aldertown.com'],
    ['Trouve un vol pour Aldertown avec Birchport', 'https://www.birchport.com'],
    ["Don't skip Aldertown", 'https://www.aldertown.com'],
  ] as const)
    says(text, origin, null);
  // To leave it out is said with a name as well as with an address (U-5).
  for (const text of [
    "Compare prices, but don't use Kayak",
    'Nutze Kayak nicht',
    'Skip Kayak',
    'Skip Kayak.',
    'Skip Kayak, please',
    'Compare flights and skip Kayak',
    'Stay away from Kayak',
    'Leave Kayak alone',
    'Log out of Kayak',
    'Ignoriere Kayak',
    'Lass Kayak weg',
    'Évite Kayak',
    'Olvida Kayak',
  ])
    says(text, 'https://www.kayak.com', 'forbids');
  for (const text of [
    'Search everywhere except Kayak',
    'Compare flights without Kayak',
    'Alles ausser Kayak',
  ])
    says(text, 'https://www.kayak.com', 'doubts');
  assert.deepEqual(wrong, []);
  // A doubt is no yes, and it ends no login either.
  assert.equal(word('Search everywhere except on kayak.com', 'https://www.kayak.com'), 'doubts');
  assert.deepEqual(mainOf('https://www.booking.co.uk'), { label: 'booking', host: 'booking.co.uk' });
  assert.equal(mainOf('http://www.kayak.com'), null);
});
