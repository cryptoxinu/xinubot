import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { Guard } from '../../src/browser/page/guard.ts';
import { isBankCheck } from '../../src/checkout/said.ts';

test('bank.interactive: only the frame that reached the bank can continue the form there until it returns', async () => {
  const shop = 'https://shop.example.com';
  const bank = 'https://bank.example.org';
  const creq =
    'creq=' +
    Buffer.from(
      JSON.stringify({
        messageType: 'CReq',
        messageVersion: '2.2.0',
        challengeWindowSize: '05',
        acsTransID: '10000000-0000-4000-a000-000000000000',
        threeDSServerTransID: '20000000-0000-4000-a000-000000000000',
      }),
    ).toString('base64url');
  const calls: string[] = [];
  const cdp = Object.assign(new EventEmitter(), {
    send(command: string) {
      calls.push(command);
      return Promise.resolve({ frameTree: { frame: { id: 'main' } } });
    },
  });
  const page = Object.assign(new EventEmitter(), {
    context: () => ({ newCDPSession: () => Promise.resolve(cdp) }),
  }) as unknown as Page;
  const guard = await Guard.on(page, { why: () => null });
  await guard.hold((r) => {
    if (r.url.startsWith(shop + '/')) return true;
    if (r.body && isBankCheck(r.body)) return 'challenge';
    return r.inChallenge === true;
  }, true);
  const post = (url: string, postData: string, frameId = 'main', origin = bank) => {
    cdp.emit('Fetch.requestPaused', {
      requestId: 'request',
      frameId,
      resourceType: 'Document',
      request: { url, headers: { Origin: origin }, method: 'POST', postData, hasPostData: true },
    });
    return calls.at(-1) === 'Fetch.continueRequest';
  };
  const arrive = (origin: string, id = 'main') =>
    cdp.emit('Page.frameNavigated', { frame: { id, url: origin + '/page', securityOrigin: origin } });
  assert.equal(post(bank + '/3ds', creq), true);
  assert.equal(post(bank + '/verify', 'choice=yes'), false, 'the shop is still showing');
  arrive(bank);
  assert.equal(post(bank + '/verify', 'choice=yes'), true, 'interactive bank form');
  assert.equal(post(bank + '/verify', 'choice=yes', 'other'), false);
  assert.equal(post(bank + '/verify', 'choice=yes', 'main', shop), false);
  assert.equal(post('https://other.example.org/verify', 'choice=yes'), false);
  arrive(bank);
  assert.equal(post(bank + '/finish', 'confirmed=yes'), true);
  assert.equal(post(shop + '/thanks', 'result=confirmed'), true);
  arrive(shop);
  assert.equal(post(bank + '/finish', 'confirmed=yes'), false, 'the challenge is over');
});
