import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Request } from 'playwright-core';
import { type PressRequest, type Sending, answersOf } from '../../src/browser/page/requests.ts';

const SITE = 'https://shop.example.com';
const TEXT = 'The garden is open on Sunday.';
const FORM: Sending = { isReal: false, method: 'post', action: `${SITE}/write`, values: [TEXT], all: [TEXT] };

const one = (kind: PressRequest['kind'], method: string, status: number | null, body = ''): PressRequest => {
  const request = {
    ...{ url: () => `${SITE}/${kind}`, method: () => method, postData: () => body },
    isNavigationRequest: () => kind === 'page',
  } as unknown as Request;
  return { request, hops: [{ request, status }], kind, isOwn: true, status, isOver: true };
};

test('act.answer: a site that took the form has answered, though the page after it broke off', () => {
  const brokenOff = one('page', 'GET', null);
  const took = one('form', 'POST', 200, JSON.stringify({ text: TEXT }));
  assert.deepEqual(answersOf([took, brokenOff], FORM), { is: 'taken' });
  // Something else was answered, or nobody knows what stood in the form.
  assert.deepEqual(answersOf([one('form', 'POST', 200, '{}'), brokenOff], FORM), { is: 'unseen' });
  assert.deepEqual(answersOf([took, brokenOff], null), { is: 'unseen' });
  assert.deepEqual(answersOf([one('form', 'POST', 500, JSON.stringify({ text: TEXT })), brokenOff], FORM), {
    is: 'refused',
    status: 500,
  });
  assert.deepEqual(answersOf([one('form', 'POST', null, TEXT), brokenOff], FORM), { is: 'unseen' });
});
