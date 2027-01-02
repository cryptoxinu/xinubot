import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { Drives } from '../../src/connections/files/drives.ts';
import { googleDrive } from '../../src/connections/files/google.ts';
import { insertRow } from '../../src/connections/rows.ts';
import type { Tells } from '../../src/connections/turns.ts';
import { DocFiles } from '../../src/documents/index.ts';
import { OnlineReads } from '../../src/documents/online/reads.ts';
import { Snapshots } from '../../src/documents/online/source.ts';
import { ParserProcess } from '../../src/documents/parser-process.ts';
import { DocumentReader } from '../../src/documents/reader.ts';
import type { DaemonModule } from '../../src/host.ts';
import { idMaker } from '../../src/ids.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { httpOn } from '../support/directory.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { FakeAuth } from '../support/fake-auth/server.ts';
import { FakeGoogleDrive } from '../support/fake-cloud.ts';
import { scratch } from '../support/fake-network.ts';
import { type FakeSheet, FakeGoogleSheets, type Typed } from '../support/fake-sheets.ts';
import { type Asked, type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { type Cell, type SheetLab, sheetLab } from './support.ts';

export const FILE = 'pipeline-of-the-year';
export const TURN = 5 * 60_000;
/** All that the account may do. It is for reading, so that whatever writes is refused by the service. */
const SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];

/** What the service was asked for: the facts of a file, who can open it, or what is in it. */
export type Question = 'facts' | 'who' | 'cells' | 'bytes';
export interface OnlineSheetLab extends SheetLab {
  web: FixtureWeb;
  drive: FakeGoogleDrive;
  sheets: FakeGoogleSheets;
  account: string;
  /** The sheet of the owner. */
  online: FakeSheet;
  /** An account of the owner that reads files. */
  connects(): string;
  /** Somebody writes the whole sheet, a second after whoever did so before. */
  types(lines: Cell[][], file?: FakeSheet): void;
  /** Somebody writes it, and its next turn comes. */
  turns(lines?: Cell[][]): Promise<void>;
  /** The list comes in, and the tracker follows it. */
  goesOnline(lines: Cell[][]): Promise<void>;
  /** What the service was asked since the last look at this, one after the other. */
  since(): Question[];
  /** What a request of the account waits for before it goes out. */
  queue: { turn: (signal: AbortSignal, tells?: Tells) => Promise<void> };
  /** The only open notice with this code. */
  card(code: string): { id: string; text: string; actions: string[] };
}

/** What a request asks for. One that writes is none that a tracker may send. */
export function questionOf({ method, host, path }: Pick<Asked, 'method' | 'host' | 'path'>): Question {
  assert.equal(method, 'GET', `a tracker has written: ${path}`);
  if (host === 'sheets.googleapis.com') return 'cells';
  if (path.includes('alt=media')) return 'bytes';
  return /permissions|\/revisions/.test(path) ? 'who' : 'facts';
}

/** The part that reads files, of which nothing but the reader itself is there. */
const documents = (folder: string): DaemonModule => ({
  ...{ name: 'documents', core: false, requires: [] },
  wire(h) {
    const { clock } = h;
    const store = () => h.store;
    h.provide(
      'workbooks',
      new DocumentReader({
        files: () => assert.fail('no file on this Mac is read'),
        ...{ store, cloud: () => h.optional('cloudFiles'), seen: new Snapshots(clock) },
        reads: new OnlineReads({ clock, store }),
        parser: new ParserProcess({ folder, clock, sandbox: () => new PlainRunner() }),
        references: new DocFiles({ clock, store, newId: idMaker(clock), search: () => null }),
        later: () => undefined,
      }),
    );
  },
});
/** The files of accounts at the service of the test. The sign-in is ours. */
const cloudFiles = (
  http: ReturnType<typeof httpOn>,
  quarantine: string,
  queue: OnlineSheetLab['queue'],
): DaemonModule => ({
  ...{ name: 'cloud-files', core: false, requires: [] },
  wire(h) {
    const credentials = {
      ...{ entry: () => undefined, claims: () => null, token: () => Promise.resolve('a-token') },
    };
    h.provide(
      'cloudFiles',
      new Drives(
        {
          ...{ clock: h.clock, http, quarantine, store: () => h.store },
          ...{ workspace: () => h.port('workspace'), blobs: () => h.port('blobs') },
          connections: () => ({
            use: (_id, _space, fn, signal) => fn(credentials, signal ?? new AbortController().signal),
            turn: (_id, signal, tells) => queue.turn(signal, tells),
            ...{ quiet: () => undefined, reportFailure: () => undefined, noteSync: () => undefined },
          }),
        },
        [googleDrive],
      ),
    );
  },
});

/** A tracker and a sheet of the owner at Google that nobody else can open. Requests, cells and the parser are the real ones. */
export async function onlineSheetLab(t: TestContext, text?: string): Promise<OnlineSheetLab> {
  const web = await startFixtureWeb(t);
  const folder = scratch(t);
  const auth = { grantOf: () => ({ person: sam, scopes: SCOPES }) } as unknown as FakeAuth;
  const drive = new FakeGoogleDrive(web, auth, sam);
  const sheets = new FakeGoogleSheets(web, auth, sam, drive);
  // Nobody waits here, as the clock of the test stands still.
  const queue: OnlineSheetLab['queue'] = { turn: () => Promise.resolve() };
  const reads = [cloudFiles(httpOn(t, web), folder, queue), documents(folder)];
  const x = (await sheetLab(t, text, { reads })) as OnlineSheetLab;
  let [seen, accounts, written] = [0, 0, x.clock.now() - 3_600_000];
  Object.assign(x, { web, drive, sheets, queue });
  x.connects = () => {
    const id = `acc_01JZ${String(++accounts).padStart(22, '0')}`;
    x.tx((tx) => {
      insertRow(tx, x.clock, {
        ...{ id, space: 'work', kind: 'files', label: `Sam ${accounts}`, config: {}, state: 'ok' },
        connection: { service: 'google_files', inForce: 1, since: 0, deadlines: [], use: 'read' },
      });
    });
    return id;
  };
  x.account = x.connects();
  x.online = sheets.add({ id: FILE, name: 'Pipeline 2026' });
  x.types = (lines, file = x.online) => {
    file.pages.splice(0);
    file.page('Firms', lines as Typed[][]);
    file.file.rev += 1;
    file.file.changed = new Date((written += 1_000)).toISOString();
  };
  x.turns = async (lines) => {
    if (lines !== undefined) x.types(lines);
    await x.look(TURN);
  };
  x.goesOnline = async (lines) => {
    x.types(lines);
    await x.tell(x.talk, 'Put this list into the pipeline and keep it in step.');
    const source = { fileId: FILE, account: x.account };
    await x.use(x.talk, 'fill', { collection: 'pipeline', source });
    await x.use(x.talk, 'link', {
      collection: 'pipeline',
      said: 'Put this list into the pipeline and keep it in step.',
    });
    await x.look();
    assert.deepEqual([x.link()?.state, x.link()?.why], ['on', null]);
    x.since();
  };
  x.since = () => {
    const all = web.asked.slice(seen);
    seen = web.asked.length;
    return all.map(questionOf);
  };
  x.card = (code) => {
    const [one, ...others] = x.notices(code);
    assert.deepEqual(others, [], code);
    return one ?? assert.fail(`no notice ${code}`);
  };
  return x;
}
