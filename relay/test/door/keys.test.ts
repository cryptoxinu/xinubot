import assert from 'node:assert/strict';
import { type KeyObject, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { FAREWELL_BYTES } from '../../src/farewells.ts';
import {
  Admission,
  type KeyList,
  LIST_PREFIX,
  MAX_KEYS,
  MAX_REMOVED,
  MAX_SKEW_MS,
  type Refusal,
  readHostKeys,
} from '../../src/keys.ts';

const RELAY = 'https://relay.example/';
const NOW = 1_800_000_000_000;

function newKey(): { hex: string; secret: KeyObject } {
  const pair = generateKeyPairSync('ed25519');
  const der = pair.publicKey.export({ type: 'spki', format: 'der' });
  return { hex: der.subarray(-32).toString('hex'), secret: pair.privateKey };
}

const host = newKey();
const phone = newKey().hex;
const tablet = newKey().hex;

function listed(keys: string[], over: object = {}, by = host.secret): [string, string, Buffer] {
  const body = Buffer.from(
    JSON.stringify({ v: 1, kind: 'relay_keys', relay: RELAY, at: NOW, keys, ...over }),
  );
  const signature = sign(null, Buffer.concat([Buffer.from(LIST_PREFIX), body]), by).toString('base64');
  return [host.hex, signature, body];
}

const isTaken = (answer: KeyList | Refusal): boolean => typeof answer !== 'string';
const fresh = (): Admission => new Admission({ hosts: [host.hex], relay: RELAY, now: () => NOW });

test('a relay that has just started admits its hosts and nobody else', () => {
  const a = fresh();
  assert.equal(a.admits(host.hex), true);
  assert.equal(a.admits(phone), false);
  assert.equal(a.admits(''), false);
});

test('a list admits its keys, and the next list takes its place as a whole', () => {
  const a = fresh();
  assert.ok(isTaken(a.take(...listed([phone, tablet]))));
  assert.equal(a.admits(phone) && a.admits(tablet), true);
  assert.ok(isTaken(a.take(...listed([phone], { at: NOW + 1 }))));
  assert.equal(a.admits(phone), true);
  assert.equal(a.admits(tablet), false, 'a lost device is out at once');
});

test('one host cannot remove what another host listed', () => {
  const other = newKey();
  const a = new Admission({ hosts: [host.hex, other.hex], relay: RELAY, now: () => NOW });
  assert.ok(isTaken(a.take(...listed([phone]))));
  const [, signature, body] = listed([], { at: NOW + 1 }, other.secret);
  assert.ok(isTaken(a.take(other.hex, signature, body)));
  assert.equal(a.admits(phone), true);
});

test('a list that is not from the host, not for this relay or not of now changes nothing', () => {
  const [id, signature, body] = listed([phone]);
  const cases: Record<string, [string, string, Buffer]> = {
    'with too many removed keys': listed([phone], {
      removed: Array.from({ length: MAX_REMOVED + 1 }, () => tablet),
    }),
    'with a removed one that is not a key': listed([phone], { removed: [7] }),
    'signed by another key': listed([phone], {}, newKey().secret),
    'sent under an unknown host': [newKey().hex, signature, body],
    'changed after signing': [id, signature, Buffer.from(body.toString().replace(phone, tablet))],
    'without a signature': [id, '', body],
    'for another relay': listed([phone], { relay: 'https://other.example/' }),
    'of another kind': listed([phone], { kind: 'hello' }),
    'with a figure of the month that is none': listed([phone], { used: { month: '2026-12', bytes: -1 } }),
    'with something that is not a key': listed(['true']),
    'with too many keys': listed(Array.from({ length: MAX_KEYS + 1 }, () => phone)),
  };
  for (const [name, args] of Object.entries(cases)) {
    const a = fresh();
    assert.equal(a.take(...args), 'unknown', name);
    assert.equal(a.admits(phone), false, name);
  }
  // The host hears that it is the time, since the owner can set a clock.
  for (const at of [NOW - MAX_SKEW_MS - 1, NOW + MAX_SKEW_MS + 1]) {
    const a = fresh();
    assert.equal(a.take(...listed([phone], { at })), 'untimely');
    assert.equal(a.admits(phone), false);
  }
});

test('a list cannot be sent a second time', () => {
  const a = fresh();
  const first = listed([phone]);
  assert.ok(isTaken(a.take(...first)));
  assert.ok(isTaken(a.take(...listed([], { at: NOW + 1 }))));
  assert.equal(a.take(...first), 'untimely');
  assert.equal(a.admits(phone), false);
});

test('a removed device comes in for a few KB a day, until the host has told it', () => {
  let now = NOW;
  const a = new Admission({ hosts: [host.hex], relay: RELAY, now: () => now });
  assert.ok(isTaken(a.take(...listed([tablet], { removed: [phone, tablet] }))));
  assert.deepEqual([a.standing(phone), a.standing(tablet)], ['removed', 'listed']);
  assert.equal(a.admits(phone), true);
  assert.equal(a.moves(phone, FAREWELL_BYTES), true);
  assert.equal(a.admits(phone), false, 'its share of the day is used');
  assert.equal(a.moves(phone, 1), false);
  // The list that comes each minute gives it nothing new.
  assert.ok(isTaken(a.take(...listed([], { at: NOW + 1, removed: [phone] }))));
  assert.equal(a.admits(phone), false);
  now += 86_400_000;
  assert.equal(a.admits(phone), true, 'the next day it may ask again');
  assert.ok(isTaken(a.take(...listed([], { at: now }))));
  assert.deepEqual([a.standing(phone), a.admits(phone)], ['unknown', false]);
});

test('the setting of the hosts is refused when any part of it is not a key', () => {
  assert.deepEqual(readHostKeys(` ${host.hex.toUpperCase()}, ${phone},${phone}`), [host.hex, phone]);
  for (const wrong of ['', 'abc', `${phone},`, `${phone}0`])
    assert.throws(() => readHostKeys(wrong), /HOST_KEYS/);
});
