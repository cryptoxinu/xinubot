import type { ReleaseEntry } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Releases } from './fetch.ts';
import { type ProvenanceCheck, claimOf } from './provenance.ts';

/** How long the build before and its copy of the data are kept (L33, rule 9). */
export const KEPT_MS = 7 * 24 * 60 * 60_000;

/** Always ask. Only a temporary outage on this read can use a recent check of the same approval. */
export async function verifyLive(
  releases: Pick<Releases, 'proof'>,
  proves: ProvenanceCheck,
  repository: string,
  r: Pick<ReleaseEntry, 'version' | 'commit' | 'sha256'>,
  signal: AbortSignal,
  elapsed: () => number,
): Promise<void> {
  let proof: string;
  try {
    proof = await releases.proof(repository, r, signal);
  } catch (e) {
    const age = elapsed();
    if (e instanceof XinuError && e.code === 'timeout' && age >= 0 && age < 120_000 && !signal.aborted)
      return;
    throw e;
  }
  proves(proof, claimOf({ repository, version: r.version, commit: r.commit, digest: r.sha256 }));
}
