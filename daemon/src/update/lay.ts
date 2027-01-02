import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReleaseEntry } from '@xinu/proto';
import type { Helper } from '../helper/client.ts';
import type { Releases } from './fetch.ts';
import { type ProvenanceCheck, claimOf } from './provenance.ts';
import { because, whyOf } from './release.ts';

export interface LayParts {
  releases: Releases;
  proves: ProvenanceCheck;
  helper: Pick<Helper, 'call'>;
  repository: string;
  release: ReleaseEntry;
  /** `try/build` of the data folder. */
  folder: string;
  signal: AbortSignal;
}

/**
 * Fetches a release that is only tried (rule 48 of L95), and has it checked as one that is installed, but for the owner's
 * signature: by us, who built it and that nobody changed it, and by Xinu Host, that macOS knows it as ours. Xinu Host lays
 * its app in the same folder. Nothing puts it in place from there.
 */
export async function layToTry(o: LayParts): Promise<void> {
  const { release, repository, folder, signal, releases } = o;
  const { version, commit, sha256: digest } = release;
  const image = join(folder, digest);
  const proof = await fetched(async () => {
    await releases.image(repository, release, image, signal);
    return releases.proof(repository, release, signal);
  });
  o.proves(proof, claimOf({ repository, version, commit, digest }));
  await o.helper.call('system.update.lay', { release });
  await rm(image, { force: true });
}

/** What a line says that breaks is not for the owner. */
async function fetched<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    throw because(whyOf(e, 'not_reached'));
  }
}
