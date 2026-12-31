import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FormFacts, FormField } from '../../src/browser/types.ts';
import { chatSays } from '../../src/errands/chat-reader.ts';
import { limitOf, sizeDeclared, sizeInWords, sizeSaid } from '../../src/errands/file-limit.ts';
import { type SourceParts, insisted, valueOf } from '../../src/errands/sources.ts';
import {
  isPassing,
  isSameTalk,
  newLines,
  oneLine,
  opensChat,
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

test('talk.same: a chat is known by what was said in it, and before that by its window', () => {
  const [HELLO, ONE] = ['Hello, my lamp came broken.', 'Which lamp is it?'];
  const said = (by: 'me' | 'desk', text: string) => ({ by, text, at: 1 });
  const old = { ...said('desk', 'Welcome to the help desk.'), isOld: true as const };
  const of = (
    log: Parameters<typeof isSameTalk>[0]['log'],
    lines: string[],
    visit?: string,
    mine: string[] = [],
  ) => isSameTalk({ log, mine, window: 'one' }, lines, visit);
  // Nobody has said anything yet, and a greeting stands in every window.
  assert.equal(of([old], [old.text], 'one'), 'same');
  assert.equal(of([old], [old.text], 'two'), 'other');
  assert.equal(of([old], [old.text]), 'other', 'nobody can say which window it is');
  // Something was said: its own page can be loaded anew, and another case in the same window is another chat.
  const log = [old, said('me', HELLO), said('desk', ONE)];
  assert.equal(of(log, [old.text, `You: ${HELLO}`, ONE], 'two'), 'same');
  assert.equal(of(log, [old.text], 'one'), 'other');
  assert.equal(of(log, [old.text, ONE], 'one'), 'other', 'every desk asks that');
  assert.equal(of([old, said('desk', ONE)], [ONE], 'two'), 'same');
  // It went out, and the window has never shown it.
  assert.equal(of([old, said('me', HELLO)], [old.text], 'one', [HELLO]), 'unknown');
  assert.equal(of([old, said('me', HELLO)], [HELLO], 'two', [HELLO]), 'same');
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
