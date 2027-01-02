import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { CloudAccount, CloudFiles } from '../../src/connections/files/types.ts';
import { cloudFilesModule } from '../../src/connections/files/module.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import { wireTools } from '../../src/tools/wire.ts';
import { type ConnectionsTest, connectionsStart } from './connections-start.ts';
import { sam } from './fake-auth/profiles.ts';
import { FakeGoogleDrive, FakeOneDrive, type Stored } from './fake-cloud.ts';
import { hostOfFiles, oneDisk } from './mac-disk.ts';

export const RUN = 'run_01JZ0000000000000000000000';
export const DRIVE = 'www.googleapis.com';
export const GRAPH = 'graph.microsoft.com';

export interface FilesLab extends ConnectionsTest {
  google: FakeGoogleDrive;
  microsoft: FakeOneDrive;
  readonly cloud: CloudFiles;
  /** An account of Sam at this service that works, and what it takes to ask for its files. */
  joined(suite: 'google' | 'microsoft', space?: string): Promise<CloudAccount & { root: string }>;
  /** The paths that a host was asked for since the last look. */
  since(host: string): string[];
  /** What lies in the quarantine, and in the workspace of the run. */
  quarantined(): string[];
  placed(): string[];
}

/** Accounts with files as the daemon has them. Only the web is ours. */
export async function filesLab(t: TestContext, o: { picks?: true } = {}): Promise<FilesLab> {
  let root = '';
  const c = await connectionsStart(t, {
    fakes: false,
    more(h) {
      wireTools(h);
      h.provide('egressProxy', {} as never);
    },
    beside(dir, web) {
      root = dir.root;
      return [
        coreToolsModule({
          ...{ folder: root, volumes: oneDisk(), helper: hostOfFiles() },
          toTrash: () => Promise.resolve(),
          quarantined: () => Promise.resolve(false),
        }),
        cloudFilesModule({ folder: root, ca: web.ca, ...o }),
      ];
    },
  });
  const seen = new Map<string, number>();
  const list = (...path: string[]): string[] => {
    try {
      return readdirSync(join(root, ...path)).sort();
    } catch {
      return [];
    }
  };
  return Object.assign(c, {
    google: new FakeGoogleDrive(c.web, c.auth.google, sam),
    microsoft: new FakeOneDrive(c.web, c.auth.microsoft, sam),
    get cloud() {
      return c.port('cloudFiles');
    },
    async joined(suite: 'google' | 'microsoft', space = 'personal') {
      const v = await c.connect(suite, c.auth[suite], sam, { space });
      const id = v.parts?.[0]?.id;
      if (id === undefined) throw new Error('it has no part with files');
      return { id, space, root: v.id };
    },
    since(host: string) {
      const all = c.web.asked.filter((a) => a.host === host).map((a) => a.path);
      const from = seen.get(host) ?? 0;
      seen.set(host, all.length);
      return all.slice(from);
    },
    quarantined: () => list('quarantine'),
    placed: () => list('workspaces', RUN, 'files', 'in'),
  });
}

/** Files with names and texts that a query has to be careful with. */
export const PAPERS: readonly (Partial<Stored> & { id: string; name: string })[] = [
  { id: 'lease', name: 'Lease 2026.pdf', text: 'rent for the flat', changed: '2026-03-01T10:00:00Z' },
  { id: 'rent', name: "Sam's rent.pdf", text: 'rent paid', changed: '2026-04-01T10:00:00Z' },
  { id: 'photo', name: 'flat.png', type: 'image/png', changed: '2026-04-02T10:00:00Z' },
  {
    id: 'plan',
    name: 'Rent plan.pdf',
    changed: '2026-05-01T23:30:00Z',
    owner: { name: 'Álex Moss', email: 'alex@home.example' },
    others: [{ role: 'writer', kind: 'user', email: 'sam@home.example' }],
    by: { name: 'Álex Moss', email: 'alex@home.example' },
  },
];
