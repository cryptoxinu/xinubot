import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorCode } from '@xinu/proto';
import { type Failure, classify } from '../../src/models/errors.ts';
import { quotaIn } from '../../src/models/transport.ts';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const at = (iso: string): number => Date.parse(iso);

test('errors.table: the documented answers of the vendors, with their stated times', () => {
  const table: [
    string,
    number | null,
    Record<string, string>,
    string,
    ErrorCode,
    Failure['cools'],
    number?,
  ][] = [
    [
      'a limit by the minute',
      429,
      { 'retry-after': '12' },
      '{"error":{"type":"rate_limit_error"}}',
      'provider_capacity',
      'profile',
      NOW + 12_000,
    ],
    [
      'a date in the header',
      429,
      { 'retry-after': 'Wed, 23 Dec 2026 12:01:00 GMT' },
      '',
      'provider_capacity',
      'profile',
      NOW + 60_000,
    ],
    [
      'a spend cap with its day',
      429,
      {},
      '{"error":{"type":"rate_limit_error","error_code":"enforced_spend_limit_reached","message":"You will regain access on 2027-01-01 at 00:00 UTC."}}',
      'provider_quota',
      'profile',
      at('2027-01-01T00:00:00Z'),
    ],
    [
      'a limit of the owner',
      400,
      {},
      '{"error":{"message":"You have reached your specified API usage limits."}}',
      'provider_quota',
      'profile',
    ],
    [
      'an empty account',
      429,
      {},
      '{"error":{"code":"credit_balance_exhausted"}}',
      'provider_quota',
      'profile',
    ],
    [
      'Google by the minute',
      429,
      {},
      '{"error":{"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota","details":[{"quotaId":"PerMinute"},{"retryDelay":"30s"}]}}',
      'provider_capacity',
      'profile',
      NOW + 30_000,
    ],
    [
      'Google by the day',
      429,
      {},
      '{"error":{"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota","details":[{"quotaId":"RequestsPerDay"},{"retryDelay":"30s"}]}}',
      'provider_quota',
      'profile',
      NOW + 30_000,
    ],
    [
      'no workers at Ambient',
      429,
      {},
      '{"error":{"message":"No workers available"}}',
      'provider_capacity',
      'vendor',
    ],
    ['overloaded in a stream', null, {}, '{"type":"overloaded_error"}', 'provider_capacity', 'vendor'],
    [
      'a bad key at Google',
      400,
      {},
      '{"error":{"code":400,"message":"API key not valid.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}',
      'provider_auth',
      null,
    ],
    [
      'a spend limit of the key, with a short pause',
      429,
      { 'retry-after': '2' },
      '{"error":{"type":"insufficient_quota","code":"api_key_spend_limit_exceeded"}}',
      'provider_quota',
      'profile',
    ],
    [
      'an empty account, with a short pause',
      429,
      { 'retry-after': '2' },
      '{"error":{"code":"insufficient_quota"}}',
      'provider_quota',
      'profile',
    ],
    [
      'a limit of the project',
      429,
      {},
      '{"error":{"code":"project_spend_limit_exceeded"}}',
      'provider_quota',
      'profile',
    ],
    ['a gateway error', 502, {}, '<html>', 'provider_error', null],
    ['a slow gateway', 408, {}, '', 'provider_error', null],
    ['too large', 413, {}, '', 'context_too_long', null],
  ];
  for (const [name, status, headers, body, code, cools, until] of table) {
    const f = classify({ status, headers: new Headers(headers), body }, NOW);
    assert.deepEqual([f.code, f.cools, f.until], [code, cools, until], name);
  }
  const quoting = classify(
    { status: 400, headers: null, body: '{"error":{"type":"bad","message":"my secret words"}}' },
    NOW,
  );
  assert.ok(!quoting.detail.includes('secret'));
  // A word in the place of a code can be a piece of the request too.
  const shaped = classify(
    { status: 400, headers: null, body: '{"code":"my-secret-word","type":"api_error"}' },
    NOW,
  );
  assert.equal(shaped.detail, 'status 400, api_error');
});

test('errors.stated_time: a stated time keeps its seconds, and no time is earlier than the one stated', () => {
  const said = (message: string, headers = {}) =>
    classify({ status: 429, headers: new Headers(headers), body: JSON.stringify({ message }) }, NOW).until;
  const day = '2027-01-15';
  assert.equal(said(`usage limits, back at ${day}T08:02:59Z`), at(`${day}T08:02:59Z`));
  assert.equal(said(`usage limits, back at ${day} 08:02:59.250 UTC`), at(`${day}T08:02:59.250Z`));
  assert.equal(said(`usage limits, back on ${day} at 08:02 UTC`), at(`${day}T08:02:00Z`));
  assert.equal(said('busy', { 'retry-after': '1.0005' }), NOW + 1_001);
  // Less than a thousandth is lost when it is added to a date, so it is rounded up before.
  assert.equal(said(`usage limits, back at ${day}T08:02:59.0000001Z`), at(`${day}T08:02:59.001Z`));
  assert.equal(said(`usage limits, back at ${day}T08:02:59.1230000Z`), at(`${day}T08:02:59.123Z`));
  assert.equal(said('busy', { 'retry-after': `${day}T08:04:38.0000001Z` }), at(`${day}T08:04:38.001Z`));
  assert.equal(said('busy', { 'retry-after': '0.0000001' }), NOW + 1);
  const delay = JSON.stringify({ retryDelay: '2.0000001s' });
  assert.equal(classify({ status: 429, headers: null, body: delay }, NOW).until, NOW + 2_001);
  // No date can name this one, so nothing was stated.
  assert.equal(said('busy', { 'retry-after': '9'.repeat(20) }), undefined);
});

test('errors.quota: what is left is read from the headers of both kinds', () => {
  const openai = new Headers({
    'x-ratelimit-remaining-requests': '9',
    'x-ratelimit-remaining-tokens': '100',
    'x-ratelimit-reset-tokens': '6m0s',
    'x-ratelimit-reset-requests': '1s',
  });
  assert.deepEqual(quotaIn(openai, NOW), {
    requests: { left: 9, resetsAt: NOW + 1_000 },
    tokens: { left: 100, resetsAt: NOW + 360_000 },
    seenAt: NOW,
  });
  assert.equal(quotaIn(new Headers({ 'content-type': 'x' }), NOW), null);
});
