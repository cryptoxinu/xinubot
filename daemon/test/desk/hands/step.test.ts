import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VmElement } from '@xinu/proto';
import { type Seen, digestOf, outlineOf, saysLittle, under } from '../../../src/desk/sight.ts';
import { weightIn } from '../../../src/desk/presses.ts';
import { readSend } from '../../../src/tools/computer/send.ts';
import { type ActArgs, keysIn, stepOf } from '../../../src/tools/computer/step.ts';
import { TEXT_EDIT, thing } from '../../support/fake-guest.ts';

const seen = (...things: VmElement[]): Seen => {
  const elements = things.map((e, i) => ({ ...e, ref: i + 1 }));
  const sight = { number: 7, app: TEXT_EDIT, window: 'Letter', elements, cut: false };
  return { sight, gen: 3, digest: digestOf(sight, null) };
};
const WINDOW = seen(
  thing('button', 'Send', { x: 10, y: 10 }),
  thing('text area', 'Body', {
    y: 60,
    width: 400,
    height: 300,
    states: ['focused', 'editable'],
    value: 'Hello',
  }),
  thing('checkbox', 'Copy to me', { y: 400 }),
);
const acts = (a: ActArgs) => stepOf(WINDOW, a).acts;
const presses = (a: ActArgs): boolean => stepOf(WINDOW, a).isPress;

test('hands.keys: a chord is told by the names of the keys, held ones first', () => {
  assert.deepEqual(keysIn('cmd+Shift+s'), ['MetaLeft', 'ShiftLeft', 'KeyS']);
  assert.deepEqual(keysIn('enter'), ['Enter']);
  assert.deepEqual(keysIn('ctrl+1'), ['ControlLeft', 'Digit1']);
  for (const no of ['', 'cmd', 'cmd+', 's+cmd', 'cmd+ab', 'hyper+s'])
    assert.throws(() => keysIn(no), { code: 'invalid_argument' }, no);
});

test('hands.step: a step names the thing as it was seen, and a ref of an earlier look is none', () => {
  const { target, words } = stepOf(WINDOW, { step: 'click', ref: '7.1' });
  assert.deepEqual(target, { sight: 7, ref: 1, role: 'button', label: 'Send' });
  assert.equal(words, 'press button "Send"');
  assert.throws(() => stepOf(WINDOW, { step: 'click', ref: '6.1' }), { code: 'stale_reference' });
  assert.throws(() => stepOf(WINDOW, { step: 'click', ref: '7.9' }), { code: 'stale_reference' });
  assert.throws(() => stepOf(WINDOW, { step: 'click' }), { code: 'invalid_argument' });
  assert.equal(stepOf(WINDOW, { step: 'click', x: 20, y: 15 }).element?.label, 'Send');
});

test('hands.step: only what could do something at once is looked at more closely', () => {
  assert.equal(presses({ step: 'click', ref: '7.1' }), true);
  assert.equal(presses({ step: 'click', ref: '7.3' }), false);
  assert.equal(presses({ step: 'click', x: 1400, y: 800 }), true, 'nobody can say what lies there');
  assert.equal(presses({ step: 'keys', keys: 'cmd+enter' }), true);
  assert.equal(presses({ step: 'keys', keys: 'shift+tab' }), false);
  assert.equal(presses({ step: 'scroll', ref: '7.2' }), false);
});

test('hands.type: a line break never sends, and paragraphs press Return between them', () => {
  assert.deepEqual(acts({ step: 'type', text: 'a\nb' }), [
    { kind: 'text', text: 'a' },
    { kind: 'keys', keys: ['ShiftLeft', 'Enter'] },
    { kind: 'text', text: 'b' },
  ]);
  assert.equal(presses({ step: 'type', text: 'a\nb' }), false);
  const plain = seen(thing('text area', 'Document', { states: ['focused', 'editable'] }));
  assert.deepEqual(stepOf(plain, { step: 'type', text: 'a\n\nb', paragraphs: true, replace: true }).acts, [
    { kind: 'text', text: 'a', replace: true },
    { kind: 'keys', keys: ['Enter'] },
    { kind: 'keys', keys: ['Enter'] },
    { kind: 'text', text: 'b' },
  ]);
  assert.equal(presses({ step: 'type', text: 'a\nb', paragraphs: true }), false);
  assert.deepEqual(acts({ step: 'type', text: 'a\nb', paragraphs: true })[1]?.keys, ['ShiftLeft', 'Enter']);
});

test('hands.sight: the outline has a ref for each thing, says where the owner points, and knows when it says little', () => {
  const { sight } = WINDOW;
  const text = outlineOf(sight, { at: { x: 200, y: 200 } });
  assert.match(text, /- button "Send" \[7\.1\]/);
  assert.match(text, /"Body" \[7\.2\] \(focused, editable\): Hello <- the place that was asked for/);
  assert.equal(under(sight, { x: 1400, y: 890 }), null);
  assert.deepEqual([saysLittle(sight), saysLittle(seen(thing('group', 'Canvas')).sight)], [false, true]);
  const long = seen(...Array.from({ length: 900 }, (_, i) => thing('row', `Row number ${i}`, { y: i * 20 })));
  const cut = outlineOf(long.sight, { at: { x: 120, y: 899 * 20 + 5 } });
  assert.ok(cut.length < 13_000);
  assert.match(cut, /Row number 899.*<- the place/);
  assert.match(cut, /There is more in this window/);
});

test('hands.weight: only an answer of the given form is one', () => {
  assert.equal(weightIn('{"does":"send"}'), 'send');
  assert.equal(weightIn('Here: {"does":"nothing"}'), null);
  assert.deepEqual(
    [weightIn('send'), weightIn('{"does":"dance"}'), weightIn('{')],
    [undefined, undefined, undefined],
  );
});

test('hands.effects: a field, a shortcut and both ends of a drag are checked', () => {
  assert.throws(() => acts({ step: 'type', ref: '7.1', text: 'hello' }), { code: 'invalid_argument' });
  assert.throws(() => acts({ step: 'keys', ref: '7.1', keys: 'cmd+s' }), { code: 'stale_reference' });
  assert.equal(presses({ step: 'keys', keys: 'delete' }), false);
  assert.equal(presses({ step: 'drag', ref: '7.1', toRef: '7.3' }), false);
  assert.equal(presses({ step: 'type', ref: '7.2', text: 'hello' }), false);
  assert.equal(stepOf(WINDOW, { step: 'click', x: 20, y: 15 }).target?.sight, 7);
});

test('hands.batches: long text is confirmed in pieces without repeating replace', () => {
  const text = 'é'.repeat(4000);
  const parts = acts({ step: 'type', text, replace: true });
  assert.ok(parts.length > 1);
  assert.equal(parts.map((x) => x.text).join(''), text);
  assert.deepEqual(parts.filter((x) => x.replace).length, 1);
  assert.ok(parts.every((x) => (x.text?.length ?? 0) <= 512));
});

test('hands.quick: local edits, focus and menus need no reader even when it is slow', () => {
  for (const a of [
    { step: 'click', ref: '7.2' },
    { step: 'right_click', ref: '7.1' },
    { step: 'type', ref: '7.2', text: 'ordinary' },
    { step: 'keys', keys: 'cmd+s' },
  ] as const)
    assert.equal(presses(a), false);
  for (const role of [
    'menu button',
    'pop-up',
    'tab',
    'checkbox',
    'radio button',
    'disclosure',
    'switch',
    'submenu',
  ]) {
    const look = seen(thing(role, 'Go'));
    assert.equal(stepOf(look, { step: 'click', ref: '7.1' }).isPress, false);
  }
});

test('hands.split: Tab and Return each have their own focus check', () => {
  assert.deepEqual(acts({ step: 'type', text: 'one\ttwo\r\nthree' }), [
    { kind: 'text', text: 'one' },
    { kind: 'keys', keys: ['Tab'] },
    { kind: 'text', text: 'two' },
    { kind: 'keys', keys: ['ShiftLeft', 'Enter'] },
    { kind: 'text', text: 'three' },
  ]);
});

test('hands.drop: the drop control is identified even if another one moves into its place', () => {
  const [drag] = acts({ step: 'drag', ref: '7.1', toRef: '7.3' });
  assert.equal(Reflect.get(drag!, 'toRef'), 3);
  assert.equal(stepOf(WINDOW, { step: 'click', x: 20, y: 15 }).target?.ref, 1);
});

test('hands.form: one form must account for every destination, attachment and filled field', () => {
  const send = stepOf(WINDOW, { step: 'click', ref: '7.1' });
  const { sight } = WINDOW;
  const details = { kind: 'send' as const, what: 'Send', to: ['Anna'], text: 'Hello' };
  const fields = [
    thing('text', 'To:'),
    thing('field', 'To', { value: 'Anna' }),
    thing('field', 'Cc'),
    thing('field', 'Subject', { value: 'Greetings' }),
    thing('pop-up', 'From', { value: 'Work' }),
    thing('text area', 'Body', { value: 'Hello' }),
  ];
  const form = { ...sight, elements: fields };
  assert.deepEqual(readSend(sight, form, send, details), { subject: 'Greetings', from: 'Work' });
  assert.equal(readSend(sight, { ...form, cut: true }, send, details), null);
  assert.equal(readSend(sight, form, send, { ...details, account: 'Personal' }), null);
  for (const extra of [
    thing('row', 'Another recipient'),
    thing('link', ''),
    thing('image', 'another.pdf'),
    thing('field', '', { value: 'unidentified' }),
    thing('password field', 'Secret', { states: ['secret'] }),
    thing('field', 'Bcc', { value: 'Anna' }),
  ]) {
    assert.equal(readSend(sight, { ...form, elements: [...fields, extra] }, send, details), null, extra.role);
  }
  // Neither the subject nor an earlier message proves the destination.
  const noTo = [...fields.slice(2), thing('text', 'Greetings')];
  assert.equal(readSend(sight, { ...form, elements: noTo }, send, { ...details, to: ['Greetings'] }), null);
});

test('hands.replace: a leading break or tab clears the intended field before the key, exactly once', () => {
  for (const first of ['\n', '\t']) {
    const parts = acts({ step: 'type', text: first + 'tail', replace: true });
    assert.deepEqual(parts[0], { kind: 'text', text: '', replace: true });
    assert.deepEqual(parts[1]?.keys, first === '\t' ? ['Tab'] : ['ShiftLeft', 'Enter']);
    assert.deepEqual(parts[2], { kind: 'text', text: 'tail' });
  }
});
test('hands.near: only a push, an action in a menu and Return in a form ask the reader', () => {
  for (const role of [
    'checkbox',
    'radio button',
    'disclosure',
    'tab',
    'menu',
    'submenu',
    'menu item',
    'button',
  ]) {
    const item = seen(thing(role, 'Go'));
    assert.equal(
      stepOf(item, { step: 'click', ref: '7.1' }).isPress,
      ['menu item', 'button'].includes(role),
      role,
    );
  }
  const disabled = seen(thing('menu item', 'Save', { states: ['disabled'] }));
  assert.equal(stepOf(disabled, { step: 'click', ref: '7.1' }).isPress, false);
  const editor = seen(thing('text area', 'Note', { states: ['focused', 'editable'] }));
  assert.equal(stepOf(editor, { step: 'keys', keys: 'return' }).isPress, false);
  assert.equal(presses({ step: 'keys', keys: 'return' }), true);
});
