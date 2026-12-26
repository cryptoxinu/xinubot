import { createPublicKey, verify } from 'node:crypto';
import type { ProvenanceCheck } from '../../src/update/provenance.ts';
import { because } from '../../src/update/release.ts';

/** In the place of the attestation of GitHub: what `Shelf` signs with a key of the test, checked as strictly. */
export function provesWith(pub: string): ProvenanceCheck {
  const key = createPublicKey({ key: Buffer.from(pub, 'base64url'), format: 'der', type: 'spki' });
  return (bundle, claimed) => {
    const { said, signature } = JSON.parse(bundle) as { said: string; signature: string };
    const holds = verify(null, Buffer.from(said), key, Buffer.from(signature, 'base64url'));
    if (!holds || said !== JSON.stringify(claimed)) throw because('no_provenance', 'bad_signature');
  };
}
