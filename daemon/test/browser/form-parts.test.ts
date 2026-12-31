import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Request } from 'playwright-core';
import { type WholeAt, chosenOf } from '../../src/browser/page/forms.ts';
import * as requests from '../../src/browser/page/requests.ts';

const [SITE, OTHER] = ['https://www.example.com', 'https://shop.example.net'];
const whole = (origin: string, place: string, shown: number, more: Partial<WholeAt> = {}): WholeAt => ({
  ...{ origin, place, shown, isForeign: origin !== SITE, within: [] },
  ...{ isSearch: false, hasButton: true, unread: 0, carries: [] },
  ...more,
});
const MINE = { origin: SITE, place: '/0' };

test('form.whole: a form in a frame inside the form is a part of it, whichever of the two asks more', () => {
  for (const shown of [1, 9]) {
    const { doubt, parts, has } = chosenOf([
      whole(SITE, '/0', 5),
      whole(OTHER, '/0', shown, { within: [MINE] }),
    ]);
    assert.deepEqual([doubt, parts.length, has(OTHER, '/0'), has(SITE, '/0')], ['other_site', 2, true, true]);
  }
  const own = chosenOf([whole(SITE, '/0', 5), whole(SITE, '/3', 1, { within: [MINE] })]);
  assert.deepEqual([own.doubt, own.parts.length], ['two_forms', 2]);
});

test('form.whole: a form in a frame beside the form, or one that nobody sees in it, is another matter', () => {
  for (const other of [whole(OTHER, '/0', 1), whole(OTHER, '/0', 0, { within: [MINE] })]) {
    const { doubt, parts, has } = chosenOf([whole(SITE, '/0', 5), other]);
    assert.deepEqual([doubt, parts.length, has(OTHER, '/0')], [undefined, 1, false]);
  }
});

test('fill.quiet: a page that goes on with each key that is typed tells what is typed', () => {
  const { tells } = requests;
  const typed = new Set(['Robin Lark']);
  const at = `${SITE}/apply?step=1`;
  for (const url of ['/send?n=R', '/send?n=Rob', '/send?n=Robin+Lark', '/for/Robin%20L'])
    assert.equal(tells(`${SITE}${url}`, typed, at), true, url);
  for (const url of ['/apply?step=1', '/apply?step=2', '/help', '/send?n='])
    assert.equal(tells(`${SITE}${url}`, typed, at), false, url);
  // What the address of the page says already is nothing new.
  assert.equal(tells(`${SITE}/R/two`, typed, `${SITE}/R/one`), false);
});

const FORM: requests.Sending = {
  ...{ isReal: true, method: 'post', action: `${SITE}/send` },
  ...{ values: ['Robin Lark', 'I like birds'], all: ['Robin Lark', 'I like birds'] },
};
const BODY = 'n=Robin+Lark&why=I+like+birds';
const sent = (body: string, status: number | null, url = `${SITE}/send`): requests.PressRequest => {
  const request = {
    ...{ url: () => url, method: () => 'POST', postData: () => body },
    isNavigationRequest: () => false,
  } as unknown as Request;
  return { request, hops: [{ request, status }], kind: 'form', isOwn: true, status, isOver: true };
};

test('press.once: the same form is known again in both of the ways in which a page sends one', () => {
  const inParts = (line: string, why = 'I like birds'): string =>
    [`n"\r\n\r\nRobin Lark`, `why"\r\n\r\n${why}`]
      .map((x) => `--${line}\r\nContent-Disposition: form-data; name="${x}\r\n`)
      .join('') + `--${line}--\r\n`;
  const of = (body: string, url = `${SITE}/send`): string =>
    requests.contentOf({ url, method: 'POST', body });
  assert.equal(
    of(inParts('----one')),
    of(inParts('----two')),
    'the line between the parts is made up each time',
  );
  assert.equal(of(inParts('----one')), of(BODY));
  assert.notEqual(of(inParts('----one')), of(inParts('----one', 'I like trees')));
  assert.notEqual(of(BODY), of(BODY, `${SITE}/check`));
  assert.equal(of('{"n":"Robin Lark"}'), of('{"n":"Robin Lark"}', `${SITE}/send#top`));
  assert.notEqual(of('{"n":"Robin Lark"}'), of('{"n":"Robin Lark","at":2}'));
});

test('press.once: a form that went to one address twice has no answer that anybody can tell', () => {
  const { answerTo, isRepeated, withoutHeld } = requests;
  const twice = [sent(BODY, 200), sent(`${BODY}&at=2`, 200)];
  assert.equal(answerTo(FORM, twice), null, 'two submissions cannot prove a single outcome');
  assert.equal(isRepeated(FORM, twice), true);
  // One that was held back has not been there, and says nothing about the one that was.
  const [first, again] = [sent(BODY, 200), sent(BODY, null)];
  const left = withoutHeld([first, again], [{ url: `${SITE}/send`, method: 'POST', body: BODY }]);
  assert.deepEqual(left, [first]);
  assert.deepEqual(answerTo(FORM, left), { status: 200, method: 'POST' });
  assert.deepEqual(withoutHeld([first], [{ url: `${SITE}/send`, method: 'POST' }]), [first]);
  const other = sent(`${BODY}&id=2`, null, `${SITE}/send?id=2`);
  const held = { url: `${SITE}/send?id=2`, method: 'POST' };
  assert.deepEqual(withoutHeld([first, other], [{ ...held, isNew: true }]), [first]);
  // What was held back is known by what it says, also when it wanted to go first.
  const [status, message] = [sent('typing', null), sent(BODY, 200)];
  const kept = { url: `${SITE}/send`, method: 'POST', body: 'typing', isNew: true };
  assert.deepEqual(withoutHeld([status, message], [kept]), [message]);
  // Looked at under one address and sent to another is one sending.
  assert.equal(isRepeated(FORM, [sent(BODY, 200, `${SITE}/check`), sent(BODY, 200)]), false);
});

test('press.case: a message goes to the signed case when its address or its body names that one, and no other', () => {
  const [at, cases] = [`${SITE}/desk`, ['HD-20417', 't4711']];
  const to = (url: string, body?: string): boolean =>
    requests.goesToCase({ url, ...(body === undefined ? {} : { body }) }, cases);
  for (const [url, body] of [
    [`${at}?case=HD-20417`, 'Yes'],
    [`${at}/HD-20417/messages`, 'Yes'],
    [`${SITE}/tickets/HD-20417`, '{"text":"Yes"}'],
    [at, 'thread_id=t4711&text=Yes'],
    [at, '{"conversationId":"HD-20417","text":"Yes"}'],
    [at, '{"message":{"text":"Yes"},"conversation":{"id":"HD-20417"}}'],
    [`${SITE}/api/v2/desk?case=HD-20417`, 'Yes'],
    [`${at}/HD-20417/messages?case=HD-20417`, 'Yes'],
    [`${SITE}/chat/send?case=HD-20417`, '{"ticketId":"","thread":null,"text":"Yes"}'],
    [at, '--x\r\nContent-Disposition: form-data; name="case"\r\n\r\nHD-20417\r\n--x--\r\n'],
  ] as const)
    assert.ok(to(url, body), `${url} ${body}`);
  for (const [url, body] of [
    // It says nothing of a case, or only the message does.
    [at, 'Yes'],
    [at, 'It is about HD-20417'],
    [at, '{"text":"HD-20417"}'],
    [`${at}?text=HD-20417`, undefined],
    // The visit to the site is no case.
    [at, '{"session":"HD-20417","text":"Yes"}'],
    // It names another one, also beside the right one.
    [`${at}?case=HD-20418`, 'Yes'],
    [`${at}?case=HD-20417&case=HD-20418`, 'Yes'],
    [`${SITE}/tickets/HD-20418`, '{"case":"HD-20417"}'],
    [`${at}?case=HD-20417`, '{"conversation":{"id":"HD-20418"},"text":"Yes"}'],
    // The path counts by the same rule, whatever stands before the number.
    [`${at}/HD-20418/messages?case=HD-20417`, 'Yes'],
    [`${at}/HD-20417/messages?case=HD-20418`, 'Yes'],
    [`${at}/HD-20418/messages`, '{"caseId":"HD-20417","text":"Yes"}'],
    [`${at}/123?case=HD-20417`, 'Yes'],
    // However short it is, and whatever it is made of.
    [`${at}?case=HD-20417`, '{"caseId":"123","text":"Yes"}'],
    [`${at}?case=HD-20417`, '{"caseId":7,"text":"Yes"}'],
    [`${at}?case=HD-20417`, 'ticket=open&text=Yes'],
    [`${SITE}/tickets/123?case=HD-20417`, 'Yes'],
  ] as const)
    assert.ok(!to(url, body), `${url} ${body ?? ''}`);
  assert.ok(!requests.goesToCase({ url: `${at}?case=HD-20417` }, []), 'nothing was signed');
});

test('press.words: a message that is too short to be looked for is found where it stands as a whole', () => {
  const { saysWhole } = requests;
  const yes = new Set(['Yes']);
  const at = `${SITE}/desk`;
  for (const [url, body] of [
    [at, 'Yes'],
    [at, 'text=Yes&id=4'],
    [at, '{"id":4,"message":{"text":" Yes "}}'],
    [at, '--x\r\nContent-Disposition: form-data; name="text"\r\n\r\nYes\r\n--x--\r\n'],
    [`${at}?text=Yes`, undefined],
  ] as const)
    assert.ok(saysWhole(url, body, yes), `${url} ${body ?? ''}`);
  for (const body of ['{"event":"Yesterday"}', 'Yes, please', undefined])
    assert.ok(!saysWhole(at, body, yes), body);
});
