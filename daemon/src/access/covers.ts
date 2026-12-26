import type { AccessManifest } from './index.ts';
import type { Manifest, OnRow, RowReach } from './manifest.ts';
import { neverWords, rowWords } from './words.ts';

type OperationRow = Extract<OnRow, { kind: 'operation' }>;

const operationRow = (m: Manifest | undefined, tool: string, operation: string): OperationRow | undefined =>
  m?.on.find(
    (r): r is OperationRow => r.kind === 'operation' && r.tool === tool && r.operation === operation,
  );

/** The manifests of this build, and the present one, which is that with the highest id. */
export class Manifests implements AccessManifest {
  readonly #all: ReadonlyMap<string, Manifest>;
  readonly #current: { digest: string; manifest: Manifest };

  constructor(all: ReadonlyMap<string, Manifest>) {
    const [first, ...others] = all;
    if (first === undefined) throw new Error('this build holds no manifest of what full access turns on');
    const [digest, manifest] = others.reduce((a, b) => (b[1].id > a[1].id ? b : a), first);
    this.#all = all;
    this.#current = { digest, manifest };
  }

  current(): { digest: string; manifest: Manifest } {
    return this.#current;
  }

  byDigest(digest: string): Manifest | undefined {
    return this.#all.get(digest);
  }

  /** The row must be in what was signed and in what this build has now: one that changed since has another id. */
  covers(signedDigest: string, tool: string, operation: string, reach: RowReach): boolean {
    const signed = operationRow(this.byDigest(signedDigest), tool, operation);
    const now = operationRow(this.#current.manifest, tool, operation);
    return signed !== undefined && signed.rowId === now?.rowId && (now.reach === 'others' || reach === 'own');
  }

  wordsFor(row: OnRow): string {
    return rowWords(row);
  }

  added(fromDigest: string): OnRow[] {
    const had = new Set(this.byDigest(fromDigest)?.on.map((r) => r.rowId));
    return this.#current.manifest.on.filter((r) => !had.has(r.rowId));
  }

  sheet(rows: readonly OnRow[] = this.#current.manifest.on): { on: string[]; off: string[] } {
    return {
      on: [...new Set(rows.map(rowWords))],
      off: [...new Set(this.#current.manifest.never.map(({ what }) => neverWords(what)))],
    };
  }
}
