import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FormFacts, FormField } from '../../src/browser/types.ts';
import { chatSays } from '../../src/errands/chat-reader.ts';
import { limitOf, sizeDeclared, sizeInWords, sizeSaid } from '../../src/errands/file-limit.ts';
import { type SourceParts, insisted, valueOf } from '../../src/errands/sources.ts';
import {
  casesIn,
  exchangedIn,
  isBlank,
  isPassing,
  isSameTalk,
  marksIn,
  newLines,
  oneLine,
  opensChat,
  placesIn,
  seenIn,
  talkOf,
  unknownIn,
} from '../../src/errands/talk.ts';
import type { KeptField } from '../../src/errands/types.ts';

const SITE = 'https://www.example.com';
const MB = 1024 ** 2;

test('limit.said: the size that a site allows is read from its words, and nothing else is taken for one', () => {
  for (const [said, size] of [
    ['Deck (PDF, up to 10 MB)', 10 * MB],
    ['Max. file size: 2.5MB', 2.5 * MB],
    ['Files must not exceed 500 KB', 500 * 1024],
    ['PDF, 10 MB max', 10 * MB],
    ['10 megabytes or less', 10 * MB],
    // Which of them is for this kind of file only a person can say, so the larger one counts.
    ['Images up to 5 MB, documents up to 20 MB', 20 * MB],
    ['Up to 3 files', undefined],
    ['Your deck', undefined],
    ['A plan with 100 GB of storage', undefined],
  ] as const)
    assert.equal(sizeSaid(said), size, said);
  assert.deepEqual(
    ['10MB', '10485760', '10', 'large', ''].map(sizeDeclared),
    [10 * MB, 10 * MB, undefined, undefined, undefined],
    'a bare small number may be megabytes, so nothing is made of it',
  );
  assert.deepEqual([sizeInWords(11 * MB), sizeInWords(1536)], ['11 MB', '1.5 KB']);
});

const fileField = (more: Partial<FormField> = {}): FormField =>
  ({ ref: 'e1', label: 'Deck', tag: 'input', inputType: 'file', ...more }) as FormField;
const around = (fields: FormField[], text = '', along: { name: string; text: string }[] = []) =>
  ({ fields, along, text }) as unknown as Parameters<typeof limitOf>[1];

test('limit.of: what stands at the field goes before what the form and the page say', () => {
  const page = 'Upload your documents, up to 20 MB';
  const form = [{ name: 'MAX_FILE_SIZE', text: String(15 * MB) }];
  const [plain, helped, declared] = [
    fileField(),
    fileField({ help: 'At most 10 MB' }),
    fileField({ maxSize: '8MB', help: 'At most 10 MB' }),
  ];
  assert.equal(limitOf(declared, around([declared], page, form)), 8 * MB);
  assert.equal(limitOf(helped, around([helped], page, form)), 10 * MB);
  assert.equal(limitOf(plain, around([plain], page, form)), 15 * MB);
  assert.equal(limitOf(plain, around([plain], page)), 20 * MB);
  assert.equal(limitOf(plain, around([plain, plain], page)), undefined, 'nobody knows which one is meant');
  assert.equal(limitOf(plain, around([plain], 'Your plan has up to 20 GB')), undefined);
  const text = fileField({ inputType: 'text', label: 'Up to 10 MB' });
  assert.equal(limitOf(text, around([text])), undefined);
});

test('limit.insists: a file over the limit is not taken, until the owner gives the very same one once more', () => {
  const [sha256, field] = ['a'.repeat(64), 'f1'];
  const r = {
    prepare: () => ({ get: () => ({ size: 11 * MB, media_type: 'application/pdf', labels: '{}' }) }),
  };
  const parts = { r, space: 'personal', key: () => 'a2V5' } as unknown as SourceParts;
  const f = { id: field, label: 'Deck', kind: 'file', maxBytes: 10 * MB } as unknown as KeptField;
  const line = { field, source: { kind: 'file' as const, name: 'deck.pdf', sha256, bytes: 11 * MB } };
  const no = valueOf(parts, f, line);
  assert.ok('why' in no && no.isLimit === true);
  assert.match(no.why, /11 MB.*at most 10 MB/);
  const other = { ...parts, insists: [insisted(field, 'b'.repeat(64), 10 * MB)] };
  assert.ok('why' in valueOf(other, f, line), 'it was another file that they wanted there');
  const wanted = { ...parts, insists: [insisted(field, sha256, 10 * MB)] };
  assert.ok(!('why' in valueOf(wanted, f, line)));
  assert.ok('why' in valueOf(wanted, { ...f, maxBytes: 5 * MB }, line), 'they have read another limit');
  assert.ok(!('why' in valueOf(parts, { ...f, maxBytes: 12 * MB }, line)));
});

const box = (more: Partial<FormField> = {}): FormField =>
  ({ ref: 'e1', label: 'Message', tag: 'textarea', visible: true, required: false, ...more }) as FormField;
const button = (ref: string, name: string, submits = false): FormFacts['controls'][number] => ({
  ...{ ref, name, class: 'write', submits },
});
const seen = (fields: FormField[], controls: FormFacts['controls'], text = ''): FormFacts =>
  ({
    ...{ origin: SITE, documents: [SITE], sendsTo: [], fields, controls },
    said: [{ origin: SITE, text }],
  }) as unknown as FormFacts;

test('talk.window: the window of a chat is one field to write in, and a form is none', () => {
  const sends = [button('e2', 'Attach'), button('e3', 'Send')];
  const talk = talkOf(seen([box()], sends, 'Hello.\n\nHow can I help?')) ?? assert.fail('no window');
  assert.deepEqual([talk.box.ref, talk.send?.ref], ['e1', 'e3']);
  assert.deepEqual(talk.lines, ['Hello.', 'How can I help?']);
  assert.deepEqual(talk.receives, [SITE]);
  const line = box({ tag: 'input', inputType: 'text', label: 'Type your message' });
  assert.equal(talkOf(seen([line], []))?.send, undefined, 'without a button it is the Enter key');
  const name = box({ ref: 'e4', tag: 'input', inputType: 'text', label: 'Full name', required: true });
  assert.equal(talkOf(seen([name], [button('e3', 'Start chat', true)])), null);
  assert.equal(talkOf(seen([name, box()], [button('e3', 'Send', true)])), null);
  assert.equal(talkOf(seen([box({ visible: false })], [])), null);
});

test('talk.opens: the button that opens a chat is found when it is the only one', () => {
  assert.equal(opensChat(seen([], [button('e1', 'Search'), button('e2', 'Chat with us')])), 'e2');
  assert.equal(opensChat(seen([], [button('e1', 'Live chat'), button('e2', 'Chat now')])), null);
  assert.equal(opensChat(seen([], [button('e1', 'Start chat', true)])), null, 'that sends a form');
});

test('talk.lines: what is new was said by the desk, but for our own words, each of which is taken off once', () => {
  const before = seenIn(['Welcome.', 'Yes.']);
  const now = ['Welcome.', 'Yes.', 'You: I ordered a lamp', 'Yes.', 'Which one?'];
  assert.deepEqual(newLines(now, before, ['I ordered a lamp']), { said: ['Yes.', 'Which one?'], left: [] });
  assert.deepEqual(newLines(['Welcome.'], before, ['Still on its way']), {
    said: [],
    left: ['Still on its way'],
  });
  // Older lines scroll away and come back.
  const after = seenIn(['Which one?'], seenIn(now, before));
  assert.deepEqual(newLines(now, after, []).said, []);
  // The desk says our short word as well.
  assert.deepEqual(newLines(['Yes', 'Yes'], {}, ['Yes']), { said: ['Yes'], left: [] });
});

test('talk.same: a chat is known by its case, its window and all that was said in it, before each message', () => {
  const [HELLO, ONE, MORE] = ['Hello, my lamp came broken.', 'Which lamp is it?', 'The one of last week.'];
  const [WELCOME, CASE] = ['Welcome to the help desk.', 'Case 7'];
  const opened = [WELCOME, CASE];
  const same = (
    chat: Parameters<typeof isSameTalk>[0],
    lines: readonly string[],
    visit: string | undefined,
    places = ['a'],
    cases = ['c'],
  ): string => isSameTalk(chat, { lines, places, cases }, visit);
  /** The chat as it is kept once these lines were seen, the first two of them at its beginning. */
  const kept = (lines: string[], own: string[] = [], mine: string[] = []) => ({
    log: own.map((text) => ({ by: 'me' as const, text, at: 1 })),
    ...{ mine, seen: seenIn(lines), window: 'one', places: ['a'], cases: ['c'] },
    ...{ opening: marksIn(opened), exchanged: exchangedIn(lines, marksIn(opened)) },
  });
  // Nobody has said anything yet, and a greeting stands in every window.
  const fresh = kept(opened);
  assert.equal(same(fresh, opened, 'one'), 'same');
  assert.equal(same(fresh, opened, 'two'), 'other');
  assert.equal(same(fresh, opened, undefined), 'other', 'nobody can say which window it is');
  assert.equal(same(fresh, [WELCOME], 'one'), 'other', 'the document alone proves nothing');
  // Another case can begin with the very same words, so the window has to be made of the same pieces too.
  assert.equal(same(fresh, opened, 'one', ['b']), 'other', 'the words are the same, and the window is not');
  assert.equal(same(fresh, opened, 'one', ['a', 'b']), 'same', 'something came to it');
  const nameless = { ...fresh, places: [] };
  assert.deepEqual([isBlank(nameless), same(nameless, opened, 'one')], [true, 'unknown']);
  assert.equal(same(fresh, opened, 'one', ['a'], ['d']), 'other', 'it names another case');
  const caseless = { ...fresh, cases: [] };
  assert.deepEqual([isBlank(caseless), same(caseless, opened, 'one', ['a'], [])], [true, 'unknown']);
  const asked = kept([...opened, ONE]);
  assert.equal(same(asked, [...opened, ONE], 'one'), 'same');
  assert.equal(same(asked, [...opened, ONE], 'two'), 'other', 'every desk asks that');

  // Something was said: all of it has to stand there, in its order.
  const all = [...opened, `You: ${HELLO}`, ONE, `You: ${MORE}`];
  const chat = kept(all, [HELLO, MORE]);
  assert.equal(same(chat, all, 'one'), 'same');
  assert.equal(same(chat, all, 'one', ['b']), 'other', 'it is drawn anew, also with our own words in it');
  assert.equal(same(chat, all, 'one', ['a'], ['d']), 'other', 'the same words under another case');
  assert.equal(same(chat, all, 'one', ['a'], []), 'other', 'it names its case no more');
  assert.equal(same(chat, all, 'two'), 'other', 'its page has loaded itself anew');
  assert.equal(same(chat, all.slice(2), 'one'), 'other', 'the greeting has gone');
  assert.equal(same(chat, all.slice(2), 'two'), 'other');
  assert.equal(same(chat, [...all.slice(0, 4), '14:05', `You: ${MORE}`, 'Thank you.'], 'one'), 'same');
  for (const [what, lines] of [
    ['one of our lines', [...opened, `You: ${HELLO}`]],
    ['the last lines', [...opened, ONE, `You: ${MORE}`]],
    ['the lines in another order', [...opened, `You: ${MORE}`, ONE, `You: ${HELLO}`]],
    ['the greeting', opened],
  ] as const)
    for (const visit of ['one', 'two']) assert.equal(same(chat, lines, visit), 'other', what);

  // It went out, and the window has never shown it, or shows it for the first time.
  const sent = kept(opened, [HELLO], [HELLO]);
  assert.equal(same(sent, opened, 'one'), 'unknown');
  assert.equal(same(sent, opened, 'two'), 'other');
  assert.equal(same(sent, [...opened, HELLO], 'one'), 'same');
  // By a window in which nothing stands nobody knows it again.
  const blank = { ...kept([]), opening: [] };
  assert.deepEqual([isBlank(blank), same(blank, [], 'one')], [true, 'unknown']);
});

test('talk.cases: a case is named around the field or in the address, by a number of its own', () => {
  const of = (n: string, holds = true): number =>
    casesIn([{ n: `@ ${n}`, text: '', ...(holds ? { holds: true as const } : {}) }]).length;
  for (const n of [
    ...['data-case HD-20417', 'data-chat-session-id 7f3a-91', 'data-conversationid 20417', 'threadId t-4711'],
    ...['id chat-20417', 'chat_id 20417', `${SITE}/help?case=20417`, `${SITE}/tickets/20417`],
    ...[`${SITE}/help#/chat/20417`, `${SITE}/help#ticket=ab12cd`],
  ])
    assert.equal(of(n), 1, n);
  for (const n of [
    // The visit to the site, the window, the company, one message, or a word that says how it stands.
    ...[
      'data-chat-widget-id 20417',
      'id chat-widget-20417',
      'data-account-id 20417',
      'data-message-id 20417',
    ],
    ...[
      'data-case open',
      'data-case 1',
      'data-session-id 7f3a-91',
      'data-chat 20417',
      'data-showcase 20417',
      'data-id 20417',
    ],
    ...[
      `${SITE}/help`,
      `${SITE}/help/20417`,
      `${SITE}/chat/support`,
      `${SITE}/help?page=20417`,
      `${SITE}/help?session=ab12cd`,
    ],
  ])
    assert.equal(of(n), 0, n);
  assert.equal(of('data-case HD-20417', false), 0, 'it stands somewhere else on the page');
  const named = (id: string): string[] => casesIn([{ n: `@ data-case ${id}`, text: '', holds: true }]);
  assert.notDeepEqual(named('HD-20417'), named('HD-20418'));
});

test('talk.places: of a piece that says a time only its place counts, and one that goes on by itself not at all', () => {
  const of = (n: string, text: string): string[] => placesIn([{ n, text }]);
  assert.notDeepEqual(of('1.3/0', 'Welcome'), of('1.4/0', 'Welcome'));
  assert.notDeepEqual(of('1.3/0', 'Welcome'), of('1.3/1', 'Welcome'), 'it was written anew');
  assert.deepEqual(of('1.3/0', 'Kim, 14:05'), of('1.3/1', 'Kim, 14:06'));
  assert.notDeepEqual(of('1.3/0', 'Kim, 14:05'), of('1.4/0', 'Kim, 14:05'));
  for (const text of ['Kim, 2 min ago', 'Kim is typing…', '14:05', 'Connecting…'])
    assert.deepEqual(of('1.3/0', text), [], text);
  assert.equal(of('@ data-case 7', '').length, 1);
});

test('talk.marks: the time beside a line and a window that is still loading are nothing to know a chat by', () => {
  assert.deepEqual(marksIn(['Kim, 2 min ago', 'Connecting…', '14:05']), marksIn(['Kim, 3 min ago']));
  assert.notDeepEqual(marksIn(['It costs 20 EUR']), marksIn(['It costs 30 EUR']));
  // The same line said once more was said since.
  const opening = marksIn(['Yes', 'Help']);
  assert.deepEqual(exchangedIn(['Yes', 'Help', 'Yes'], opening), marksIn(['Yes']));
  assert.deepEqual(newLines(['You: Yes', 'Yes'], {}, ['Yes']), { said: ['Yes'], left: [] });
});

test('talk.passing: a time and "is typing" are no answer', () => {
  for (const line of [
    '14:05',
    'Today, 2:05 PM',
    'just now',
    '2 min ago',
    'Delivered',
    'Kim is typing…',
    '...',
  ])
    assert.ok(isPassing(line), line);
  for (const line of ['Yes', '20 EUR', 'It was sent today.', 'Read our terms'])
    assert.ok(!isPassing(line), line);
  assert.equal(oneLine(' Hello,\n\n I am  Robin '), 'Hello, I am Robin');
});

test('talk.unknown: a number or an address that nobody has given is found, however the known ones are written', () => {
  const known = ['Order number: LK-20417', 'My phone is 0170 123 45 67.', 'robin@example.net'];
  const of = (message: string): string | null => unknownIn(message, known, 2027);
  assert.equal(of('It is order LK-20417, my phone is 01701234567, and the year is 2027.'), null);
  assert.equal(of('I have 2 lamps of 60 watts.'), null, 'small numbers are left to the reader');
  assert.equal(of('It is order LK-20418.'), '20418');
  assert.equal(of('Write to Robin@example.net.'), null);
  assert.equal(of('Write to robin@example.org.'), 'robin@example.org');
});

test('talk.reader: an answer of a model without the form is none, and then the owner reads the message', () => {
  assert.deepEqual(chatSays('{"message":"binds","asked":true}'), { message: 'binds', asked: true });
  assert.deepEqual(chatSays('Here: {"message":"fine","asked":false}'), { message: 'fine', asked: false });
  for (const answer of ['fine', '{"message":"send it","asked":false}', '{"message":"fine"}', '[]', ''])
    assert.equal(chatSays(answer), null, answer);
});
