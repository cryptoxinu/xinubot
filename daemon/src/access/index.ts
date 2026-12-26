import type { Manifest, OnRow, RowReach } from './manifest.ts';

export type { Manifest, NeverRow, OnRow, RowReach } from './manifest.ts';

/** What full access turns on (R-196). It decides nothing about an action: `covers` is one more condition of the policy. */
export interface AccessManifest {
  current(): { digest: string; manifest: Manifest };
  /** Of a digest that this build does not hold: undefined. */
  byDigest(digest: string): Manifest | undefined;
  /** Whether the owner has signed for this, asked at every use. */
  covers(signedDigest: string, tool: string, operation: string, reach: RowReach): boolean;
  /** In words that are fixed in the build. */
  wordsFor(row: OnRow): string;
  /** What the present manifest has and that one has not. */
  added(fromDigest: string): OnRow[];
  /** The two lists of the sheet: what it turns on and what stays off, each sentence once. */
  sheet(rows?: readonly OnRow[]): { on: string[]; off: string[] };
}

declare module '../host.ts' {
  interface PortMap {
    accessManifest: AccessManifest;
  }
}
