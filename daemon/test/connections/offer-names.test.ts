import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bareNames } from '../../src/connections/bare-names.ts';
import { type Nameable, isNamedIn, plainWords, serviceCalled } from '../../src/connections/names.ts';

const service = (id: string, name: string, kinds: string[] = [], more: Partial<Nameable> = {}): Nameable => ({
  ...{ id, name, kinds, aliases: [], available: true },
  ...more,
});
const ALL = [
  service('google', 'Google', ['mail', 'calendar', 'files'], { aliases: ['gmail', 'google mail'] }),
  service('microsoft', 'Microsoft 365', ['mail', 'calendar'], { aliases: ['outlook', 'microsoft'] }),
  service('imap', 'Other mail', ['mail']),
  service('slack', 'Slack', ['chat']),
  service('notes', 'Notes', ['files']),
  service('own', 'Own notes', ['files']),
  service('board', 'Monday.com'),
  service('cafe', 'Café Résumé'),
  service('coast', 'The Bank of the Coast'),
  service('shut', 'Closed Box', ['files'], { available: false, note: 'It takes no new programs.' }),
];
const found = (text: string): string | string[] => {
  const m = serviceCalled(text, ALL);
  if (m.is === 'one') return m.service.id;
  return m.is === 'several' ? m.services.map((s) => s.id) : m.is;
};

test('offer.names: a service is found by its name and its other names, whatever the case, the accents and the words around it', () => {
  for (const [text, id] of [
    ...[
      ['google', 'google'],
      ['  GMAIL ', 'google'],
      ['my Google account', 'google'],
      ['Google for my mail', 'google'],
    ],
    ...[
      ['365', 'microsoft'],
      ['Outlook', 'microsoft'],
      ['cafe resume', 'cafe'],
      ['Monday.com', 'board'],
    ],
    // The longest name that is in it, and not each that is a part of it.
    ...[
      ['Notes', 'notes'],
      ['own notes', 'own'],
      ['the own notes server', 'own'],
    ],
    // Small words are a part of some names.
    ...[
      ['Bank of the Coast', 'coast'],
      ['my bank coast account', 'coast'],
      ['Bank of the Coast for work and slips', 'coast'],
    ],
    ['Closed Box', 'shut'],
    ['my work account', 'none'],
  ])
    assert.equal(found(text ?? ''), id, text);
});

test('offer.names: a word for a kind names all of that kind, those that can be connected today', () => {
  assert.deepEqual(found('my work mail'), ['google', 'microsoft', 'imap']);
  assert.deepEqual(found('e-mail'), ['google', 'microsoft', 'imap']);
  assert.deepEqual(found('calendar'), ['google', 'microsoft']);
  assert.deepEqual(found('files'), ['google', 'notes', 'own']);
  assert.equal(found('chat'), 'slack');
});

test('offer.names: an unknown name gives the three that are written most like it, and none that is closed', () => {
  const m = serviceCalled('Slak', ALL);
  assert.ok(m.is === 'none');
  assert.equal(m.nearest.length, 3);
  assert.equal(m.nearest[0], 'Slack');
  const other = serviceCalled('Closed Bax', ALL);
  assert.ok(other.is === 'none' && !other.nearest.includes('Closed Box'));
  // Only words around a name, and no name.
  assert.equal(found('my account'), 'none');
});

test('offer.no_address: an address, a path and a person at a server are no names', () => {
  for (const text of [
    ...['https://notes.example.com/mcp', 'notes.example.com', 'google.example', '../google', 'google/mail'],
    ...['sam@firm.example', 'google\nslack', 'localhost:8080', '[::1]', '…', 'x'.repeat(81)],
  ])
    assert.equal(found(text), 'no_name', text);
});

test('offer.own_words: a name counts as a word of its own, also with an ending or beside another script', () => {
  const [google, , , slack] = ALL as [Nameable, Nameable, Nameable, Nameable];
  for (const said of [
    'Connect Google, please',
    'my GMAIL',
    'Googles mail',
    'verbinde mein Google-Konto',
    '连接Google账户',
  ])
    assert.ok(isNamedIn(said, google, []), said);
  for (const said of ['a slackline for the garden', 'connect my mail', ''])
    assert.ok(!isNamedIn(said, slack, []), said);
  assert.ok(isNamedIn('connect my mail', google, google.kinds));
  assert.ok(!isNamedIn('connect my mail', google, ['calendar', 'files']));
  assert.ok(!isNamedIn('connect my mail', slack, slack.kinds));
  assert.equal(plainWords(' Straße  &  Café! '), 'strasse cafe');
});

test('offer.names: a connector of a bot is found by its bare name only where nothing else is, or looks, like it', () => {
  const others = ALL.flatMap((s) => [s.name, ...s.aliases].map((name) => ({ id: s.id, name })));
  const free = (...names: string[]): string[] => [
    ...bareNames(
      names.map((name, n) => ({ id: `own_${n}`, name })),
      () => others,
    ).values(),
  ];
  assert.deepEqual(free('Halden', 'Lumo Home'), ['Halden', 'Lumo Home']);
  // The letters of others that are drawn like ours, a figure for a letter, and signs between them.
  for (const name of [
    'Google',
    'G\u043e\u043egle',
    'G00gle',
    'Goo gle',
    'S1ack',
    'Google Mail Plus',
    'G\u043e\u043egle Plus',
    'Microsoft',
  ])
    assert.deepEqual(free(name), [], name);
  // Words for a kind of service, and those that stand around every name.
  for (const name of ['Mail', 'My files', 'Account', 'The App']) assert.deepEqual(free(name), [], name);
  // Of two that pass for each other neither has it.
  assert.deepEqual(free('Halden', 'Ha1den', 'Lumo'), ['Lumo']);
});
