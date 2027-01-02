import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ActionContent, Json, JsonObject, PairingOffer, SignedKind } from '../../gen/ts/index.ts';
import type { Vector } from '../../src/make-vectors.ts';
import {
  actionDigest,
  canonicalJson,
  hostTag,
  namesItsTerms,
  offerProofText,
  parsePairing,
  parseSignedBody,
  resumeProof,
  sha256Hex,
  successorProof,
  verifySignature,
} from '../../src/signing.ts';
import { readJson, validatorOf } from '../helpers.ts';

const vectors = readJson('proto/vectors/signing-v1.json') as Vector[];

const KINDS: Record<string, SignedKind[]> = {
  ApprovalBody: ['approval'],
  GrantBody: ['grant'],
  SeriesApprovalBody: ['approval_series'],
  OwnerBody: [
    ...(['policy', 'limit', 'proposal', 'automation', 'purge', 'resume', 'folder', 'resolve'] as const),
    ...(['release', 'rollback', 'device', 'mandate', 'takeover'] as const),
    ...(['health_kinds', 'owner_place'] as const),
    ...(['house_remove', 'house_no_heat', 'link_relay', 'site_fill', 'export', 'restart', 'call'] as const),
    ...(['plan_leave'] as const),
    ...(['code_source'] as const),
    ...(['vault_setup', 'vault_choice', 'vault_device', 'vault_rekey', 'vault_show'] as const),
    ...(['unlock', 'lock', 'pin', 'phone_line', 'answering'] as const),
    ...(['house_camera', 'house_camera_sound', 'house_act', 'house_choice', 'house_network'] as const),
    ...(['hosted_notice', 'retire', 'restore'] as const),
  ],
};

/** What stands in the place of a signature is made with the secret that stands beside it. */
const KEYED = new Set(['HostTag', 'SuccessorProof', 'ResumeProof']);

/** Their signatures are good, and yet no version takes their shape any more. */
const RETIRED = new Set(['offer, with a link key', 'offer, another link key', 'owner, how the app locks']);

function accepts(body: string, type: string): boolean {
  try {
    parseSignedBody(body, KINDS[type] ?? []);
    return true;
  } catch {
    return false;
  }
}

function parsesAsPairing(body: string, type: string): boolean {
  try {
    return parsePairing(body).kind === (type === 'PairingBody' ? 'pairing' : 'pairing_answer');
  } catch {
    return false;
  }
}

function verdict(v: Vector): boolean {
  const { signature = '', publicKey = '' } = v;
  const text = typeof v.input === 'string' ? v.input : canonicalJson(v.input);
  const value = JSON.parse(text) as JsonObject;
  switch (v.type) {
    case 'ActionContent':
      return validatorOf(v.type)(value) && actionDigest(value as unknown as ActionContent) === v.sha256;
    case 'HostTag': {
      const [secret, hash, offerId] = [value['secret'], value['daemonKeyHash'], value['offerId']].map(String);
      return hostTag(Buffer.from(secret ?? '', 'base64url'), hash ?? '', offerId ?? '') === signature;
    }
    case 'SuccessorProof': {
      const [secret, daemonKeyHash = '', nonce = ''] = [
        value['secret'],
        value['daemonKeyHash'],
        value['nonce'],
      ].map(String);
      return successorProof(Buffer.from(secret ?? '', 'base64url'), { nonce, daemonKeyHash }) === signature;
    }
    case 'ResumeProof': {
      const { secret, computer, takeId, gen, fresh } = value as Record<string, string | number>;
      const o = {
        computer: String(computer),
        takeId: String(takeId),
        gen: Number(gen),
        fresh: String(fresh),
      };
      return resumeProof(Buffer.from(String(secret), 'base64url'), o) === signature;
    }
    case 'PairingOffer': {
      const offer = value as unknown as PairingOffer;
      assert.equal(offer.proof, signature);
      return validatorOf(v.type)(value) && verifySignature(offerProofText(offer), offer.proof, offer.signPub);
    }
    case 'PairingBody':
    case 'PairingAnswer':
      return parsesAsPairing(text, v.type) && verifySignature(text, signature, publicKey);
    case 'MandateSelection': {
      const { sheet, terms } = value as { sheet: { grants: string[] }; terms: JsonObject[] };
      return namesItsTerms(sheet.grants, terms.map(canonicalJson));
    }
    case 'ProofBody':
      return validatorOf(v.type)(value) && verifySignature(text, signature, publicKey);
    default:
      return accepts(text, v.type) && verifySignature(text, signature, publicKey);
  }
}

function canonicalOf(v: Vector): string {
  const value = (typeof v.input === 'string' ? JSON.parse(v.input) : v.input) as Json;
  if (v.type === 'PairingOffer') return offerProofText(value as unknown as PairingOffer);
  if (!KEYED.has(v.type)) return canonicalJson(value);
  return canonicalJson(
    Object.fromEntries(Object.entries(value as JsonObject).filter(([k]) => k !== 'secret')),
  );
}

test('signing.vectors: every case gives the listed text, digest and verdict', () => {
  assert.ok(vectors.length > 50);
  assert.equal(new Set(vectors.map((v) => v.name)).size, vectors.length);
  for (const v of vectors) {
    assert.equal(canonicalOf(v), v.canonical, v.name);
    assert.equal(sha256Hex(v.canonical), v.sha256, v.name);
    assert.equal(verdict(v), v.valid && !RETIRED.has(v.name), v.name);
    assert.equal(v.why === undefined, v.valid, v.name);
  }
});

// A build in use reads what an older one has signed. This pins the cases that were there first; later ones only follow them.
test('signing.vectors: no case that was there once is changed or gone', () => {
  const file = join(import.meta.dirname, '..', '..', 'vectors', 'signing-v1.json');
  const first = readFileSync(file, 'utf8').split('\n').slice(1, 83);
  assert.equal(
    sha256Hex(first.map((line) => line.replace(/,$/, '')).join('\n')),
    'd44134806e608c088ba41ffc5b076b65c7afd1e7f61530cdde7c508efb37ea55',
  );
});

test('signing.vectors: each valid signature fails with one byte changed', () => {
  for (const v of vectors) {
    if (!v.valid || v.publicKey === undefined || v.signature === undefined) continue;
    const { canonical, signature, publicKey } = v;
    assert.ok(verifySignature(canonical, signature, publicKey), v.name);
    assert.equal(verifySignature(`${canonical} `, signature, publicKey), false, v.name);
    const bytes = Buffer.from(signature, 'base64url');
    bytes[10] = (bytes[10] ?? 0) ^ 1;
    assert.equal(verifySignature(canonical, bytes.toString('base64url'), publicKey), false, v.name);
  }
});

test('signing.vectors: a grant without the fields of a mandate has the bytes it always had', () => {
  const old = vectors.find((v) => v.name === 'grant, standing');
  assert.ok(old);
  const body = parseSignedBody(old.canonical, ['grant']);
  assert.equal(canonicalJson(body as unknown as JsonObject), old.canonical);
  assert.deepEqual(
    [body.mandateId, body.covers, body.perDay, body.sameText, body.errand],
    Array(5).fill(undefined),
  );
});

test('signing.vectors: a body is refused where its kind is not expected', () => {
  const approval = vectors.find((v) => v.name === 'approval, once');
  assert.ok(approval);
  assert.equal(parseSignedBody(approval.canonical, ['grant', 'approval']).kind, 'approval');
  assert.throws(() => parseSignedBody(approval.canonical, []));
  assert.throws(() => parseSignedBody(approval.canonical, ['grant']));
  for (const text of ['', 'null', '[]', '{}', '"approval"', '{"kind":"approval"}']) {
    assert.throws(() => parseSignedBody(text, ['approval']), text);
  }
});

// Swift reads the same cases with a list of kinds of its own, so a kind without a case could be missing there unseen.
test('signing.vectors: every kind that is signed has a case that is good', () => {
  const good = new Set(
    vectors.flatMap((v) => (v.valid && typeof v.input !== 'string' ? [(v.input as JsonObject)['kind']] : [])),
  );
  const missing = Object.values(KINDS)
    .flat()
    .filter((kind) => !good.has(kind));
  assert.deepEqual(missing, []);
});
