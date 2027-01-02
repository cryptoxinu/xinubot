import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Claimed, checkProvenance, claimOf } from '../../src/update/provenance.ts';

/** The public attestation of a release of the GitHub command line: made by the very service that signs ours. */
const real = readFileSync(join(import.meta.dirname, '../fixtures/update/provenance.json'), 'utf8');
const claimed: Claimed = {
  digest: '5260581d82409079b77fbd6dfb16e31566f57079fc7959cd0be27e915d2f357e',
  signer: 'https://github.com/cli/cli/.github/workflows/deployment.yml@refs/heads/trunk',
  repository: 'cli/cli',
  commit: '2f28d66fec4786d7e0fe6e549407932b73435b81',
};
type Bundle = {
  dsseEnvelope: { payload: string; signatures: { sig: string }[] };
  verificationMaterial: { tlogEntries: { integratedTime?: string; inclusionProof?: { rootHash: string } }[] };
};
const changed = (fn: (b: Bundle) => void): string => {
  const b = JSON.parse(real) as Bundle;
  fn(b);
  return JSON.stringify(b);
};
const refused = (text: string, c: Claimed): void =>
  assert.throws(
    () => checkProvenance(text, c),
    (e: { details?: { reason?: string } }) => e.details?.reason === 'no_provenance',
  );

test('update.signed_only: the proof of a real build holds without a network, and each other claim is refused', () => {
  checkProvenance(real, claimed);
  refused(real, { ...claimed, digest: 'ab'.repeat(32) });
  refused(real, { ...claimed, commit: 'ab'.repeat(20) });
  refused(real, { ...claimed, repository: 'cli/other' });
  // A name that only begins as the right one, and one with a sign that a pattern would read as "any".
  refused(real, { ...claimed, signer: claimed.signer.slice(0, -1) });
  refused(real, { ...claimed, signer: claimed.signer.replace('github.com', 'githubxcom') });
  refused(real, claimOf({ ...claimed, version: '1.2.0' }));
});

test('update.signed_only: a proof that was changed anywhere, or is none, is refused', () => {
  refused(
    changed((b) => {
      const s = Buffer.from(b.dsseEnvelope.payload, 'base64').toString('utf8');
      b.dsseEnvelope.payload = Buffer.from(s.replace(claimed.digest, 'ab'.repeat(32))).toString('base64');
    }),
    { ...claimed, digest: 'ab'.repeat(32) },
  );
  refused(
    changed((b) => {
      const [one] = b.dsseEnvelope.signatures;
      if (one !== undefined) one.sig = `A${one.sig.slice(1)}`;
    }),
    claimed,
  );
  refused(
    changed((b) => (b.verificationMaterial.tlogEntries = [])),
    claimed,
  );
  for (const none of ['', '{}', 'null', '[]', real.slice(0, 2000)]) refused(none, claimed);
});
