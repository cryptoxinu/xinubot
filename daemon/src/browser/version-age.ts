import type { Clock } from '../ports.ts';
import type { Http } from '../web/http.ts';

/** What Google says of the versions it has given to everybody. Nothing about this Mac goes there. */
const RELEASES = new URL(
  'https://versionhistory.googleapis.com/v1/chrome/platforms/mac_arm64/channels/stable/versions/all/releases?order_by=version%20desc&pageSize=60',
);
const BEHIND_MS = 14 * 24 * 3_600_000;

const partsOf = (v: string): number[] => v.split('.').map(Number);
export function isOlder(a: string, b: string): boolean {
  const [x, y] = [partsOf(a), partsOf(b)];
  const at = x.findIndex((n, i) => n !== (y[i] ?? 0));
  return at !== -1 && (x[at] ?? 0) < (y[at] ?? 0);
}

/** The newest version that everybody could have had for two weeks and that is newer than ours (SEC-072). */
export function behind(ours: string, answer: string, now: number): string | null {
  const { releases } = JSON.parse(answer) as { releases?: unknown };
  if (!Array.isArray(releases)) return null;
  const old = (releases as { version?: unknown; fraction?: unknown; serving?: { startTime?: unknown } }[])
    .filter((r) => r.fraction === 1 && now - Date.parse(String(r.serving?.startTime)) >= BEHIND_MS)
    .map((r) => String(r.version))
    .filter((v) => /^\d+(?:\.\d+){3}$/.test(v) && isOlder(ours, v));
  return old.toSorted((a, b) => (isOlder(a, b) ? 1 : -1))[0] ?? null;
}

/** Null also when nobody could be asked: then nothing is claimed. */
export async function versionBehind(
  p: { http: Pick<Http, 'ask'>; clock: Clock; signal: AbortSignal },
  ours: string,
): Promise<string | null> {
  try {
    const got = await p.http.ask({
      ...{ url: RELEASES, signal: p.signal, asker: { credentialId: 'chrome_version' } },
      ...{ totalMs: 20_000, maxBytes: 1_000_000, wants: (status) => status === 200 },
    });
    return got.status === 200 ? behind(ours, got.body.toString('utf8'), p.clock.now()) : null;
  } catch {
    return null;
  }
}
