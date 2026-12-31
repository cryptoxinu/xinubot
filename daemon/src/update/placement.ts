import { join } from 'node:path';
import { systemClock as clock } from '../clock.ts';
import { Dialer, type NetworkParts } from '../web/egress/dialer.ts';
import { EgressLog } from '../web/egress/log.ts';
import { Http } from '../web/http.ts';
import { isRepository, readerIn, releasesOver } from './fetch.ts';
import { KEPT_MS, verifyLive } from './live-proof.ts';
import { checkProvenance, type ProvenanceCheck } from './provenance.ts';
import { whyOf } from './release.ts';
import { snapshotNote } from './snapshot.ts';
import { isNewer, isVersion } from './versions.ts';

/** One request by the installed daemon as the stopped account. No database, helper or bot is started.
 * The operator gets only an exit status. Even a failed read cannot expose this account's reader. */
export async function checkPlacement(
  root: string,
  words: string,
  parts?: { net: NetworkParts; ca: string; proves: ProvenanceCheck },
): Promise<number> {
  const [repository, current, version, commit, sha256, at, extra] = words.split(':');
  if (
    !repository ||
    !isRepository(repository) ||
    !current ||
    !isVersion(current) ||
    !version ||
    !isNewer(version, current) ||
    !commit ||
    !/^[0-9a-f]{40}$/.test(commit) ||
    !sha256 ||
    !/^[0-9a-f]{64}$/.test(sha256) ||
    !at ||
    !/^\d{13}$/.test(at) ||
    extra !== undefined
  )
    return 1;
  const snapshot = snapshotNote(root);
  if (snapshot?.version !== current || snapshot.at > clock.now() || clock.now() - snapshot.at >= KEPT_MS)
    return 4;
  const log = new EgressLog({ path: join(root, 'logs', 'egress.jsonl'), clock, room: () => undefined });
  try {
    const dialer = new Dialer({
      log,
      clock,
      paused: () => false,
      ...(parts === undefined ? {} : { net: parts.net }),
    });
    const http = new Http({ dialer: () => dialer, clock, ...(parts === undefined ? {} : { ca: parts.ca }) });
    const releases = releasesOver(http, clock, () => readerIn(root));
    await verifyLive(
      releases,
      parts?.proves ?? checkProvenance,
      repository,
      { version, commit, sha256 },
      new AbortController().signal,
      () => clock.now() - Number(at),
    );
    return 0;
  } catch (e) {
    const reason = whyOf(e, 'not_reached');
    if (reason === 'withdrawn') return 2;
    return reason === 'no_provenance' ? 3 : 1;
  } finally {
    log.close();
  }
}
