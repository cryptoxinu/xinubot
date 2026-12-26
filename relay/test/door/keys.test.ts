import assert from 'node:assert/strict';
import { type KeyObject, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { Admission, LIST_PREFIX, MAX_KEYS, MAX_SKEW_MS, readHostKeys } from '../../src/keys.ts';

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

const fresh = (): Admission => new Admission({ hosts: [host.hex], relay: RELAY, now: () => NOW });

test('a relay that has just started admits its hosts and nobody else', () => {
  const a = fresh();
  assert.equal(a.admits(host.hex), true);
  assert.equal(a.admits(phone), false);
  assert.equal(a.admits(''), false);
});

test('a list admits its keys, and the next list takes its place as a whole', () => {
  const a = fresh();
  assert.ok(a.take(...listed([phone, tablet])));
  assert.equal(a.admits(phone) && a.admits(tablet), true);
  assert.ok(a.take(...listed([phone], { at: NOW + 1 })));
  assert.equal(a.admits(phone), true);
  assert.equal(a.admits(tablet), false, 'a lost device is out at once');
});

test('one host cannot remove what another host listed', () => {
  const other = newKey();
  const a = new Admission({ hosts: [host.hex, other.hex], relay: RELAY, now: () => NOW });
  assert.ok(a.take(...listed([phone])));
  const [, signature, body] = listed([], { at: NOW + 1 }, other.secret);
  assert.ok(a.take(other.hex, signature, body));
  assert.equal(a.admits(phone), true);
});

test('a list that is not from the host, not for this relay or not of now changes nothing', () => {
  const [id, signature, body] = listed([phone]);
  const cases: Record<string, [string, string, Buffer]> = {
    'signed by another key': listed([phone], {}, newKey().secret),
    'sent under an unknown host': [newKey().hex, signature, body],
    'changed after signing': [id, signature, Buffer.from(body.toString().replace(phone, tablet))],
    'without a signature': [id, '', body],
    'for another relay': listed([phone], { relay: 'https://other.example/' }),
    'too old': listed([phone], { at: NOW - MAX_SKEW_MS - 1 }),
    'too far ahead': listed([phone], { at: NOW + MAX_SKEW_MS + 1 }),
    'of another kind': listed([phone], { kind: 'hello' }),
    'with a figure of the month that is none': listed([phone], { used: { month: '2026-12', bytes: -1 } }),
    'with something that is not a key': listed(['true']),
    'with too many keys': listed(Array.from({ length: MAX_KEYS + 1 }, () => phone)),
  };
  for (const [name, args] of Object.entries(cases)) {
    const a = fresh();
    assert.equal(a.take(...args), null, name);
    assert.equal(a.admits(phone), false, name);
  }
});

test('a list cannot be sent a second time', () => {
  const a = fresh();
  const first = listed([phone]);
  assert.ok(a.take(...first));
  assert.ok(a.take(...listed([], { at: NOW + 1 })));
  assert.equal(a.take(...first), null);
  assert.equal(a.admits(phone), false);
});

test('the setting of the hosts is refused when any part of it is not a key', () => {
  assert.deepEqual(readHostKeys(` ${host.hex.toUpperCase()}, ${phone},${phone}`), [host.hex, phone]);
  for (const wrong of ['', 'abc', `${phone},`, `${phone}0`])
    assert.throws(() => readHostKeys(wrong), /HOST_KEYS/);
});
