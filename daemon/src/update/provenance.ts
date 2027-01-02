import { bundleFromJSON } from '@sigstore/bundle';
import { TrustedRoot } from '@sigstore/protobuf-specs';
import { type SignedEntity, Verifier, toSignedEntity, toTrustMaterial } from '@sigstore/verify';
import { because } from './release.ts';
import root from './trusted-root.json' with { type: 'json' };

export interface Claimed {
  /** What was signed: the digest of the image. */
  digest: string;
  /** Who signed it: the workflow of a repository, at a tag. */
  signer: string;
  repository: string;
  commit: string;
}
/** The release workflow of this repository, at the tag of this version, and nobody else. */
export const claimOf = (o: {
  repository: string;
  version: string;
  commit: string;
  digest: string;
}): Claimed => ({
  ...{ digest: o.digest, repository: o.repository, commit: o.commit },
  signer: `https://github.com/${o.repository}/.github/workflows/release-mac.yml@refs/tags/mac-v${o.version}`,
});
export type ProvenanceCheck = (bundle: string, claimed: Claimed) => void;

const ISSUER = 'https://token.actions.githubusercontent.com';
const STATEMENT = 'https://in-toto.io/Statement/v1';
const PROVENANCE = 'https://slsa.dev/provenance/v1';
/** The arcs that Fulcio gives to the facts of a workflow run: the runner, the repository and the commit. */
const FACT = [1, 3, 6, 1, 4, 1, 57_264, 1];
const RUNNER = 11;
const REPOSITORY = 12;
const COMMIT = 13;

const fact = (arc: number, value: string) => ({ oid: { id: [...FACT, arc] }, value: Buffer.from(value) });
const exactly = (text: string): RegExp => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

interface Statement {
  _type?: unknown;
  predicateType?: unknown;
  subject?: { digest?: { sha256?: unknown } }[];
}

/**
 * Checks the attestation of a build without a network: its certificate against the roots that ship with this build, the
 * entry in the public log, the signature, who signed, and that it speaks of this image. Throws `no_provenance`.
 */
export const checkProvenance: ProvenanceCheck = (text, claimed) => {
  try {
    const bundle = bundleFromJSON(JSON.parse(text));
    const entity: SignedEntity = toSignedEntity(bundle);
    new Verifier(toTrustMaterial(TrustedRoot.fromJSON(root))).verify(entity, {
      ...{ subjectAlternativeName: exactly(claimed.signer), extensions: { issuer: ISSUER } },
      oids: [
        fact(RUNNER, 'github-hosted'),
        fact(REPOSITORY, `https://github.com/${claimed.repository}`),
        fact(COMMIT, claimed.commit),
      ],
    });
    if (bundle.content.$case !== 'dsseEnvelope') throw new TypeError('no statement');
    const { payload, payloadType } = bundle.content.dsseEnvelope;
    if (payloadType !== 'application/vnd.in-toto+json') throw new TypeError('no statement');
    const s = JSON.parse(payload.toString('utf8')) as Statement;
    const speaksOfIt = s.subject?.some((one) => one.digest?.sha256 === claimed.digest) === true;
    if (s._type !== STATEMENT || s.predicateType !== PROVENANCE || !speaksOfIt)
      throw new TypeError('about something else');
  } catch {
    throw because('no_provenance', 'bad_signature');
  }
};
