import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { Drives } from '../../../src/connections/files/drives.ts';
import { googleDrive } from '../../../src/connections/files/google.ts';
import { microsoftDrive } from '../../../src/connections/files/microsoft.ts';
import type { CloudFiles } from '../../../src/connections/files/types.ts';
import { insertRow } from '../../../src/connections/rows.ts';
import { Turns } from '../../../src/connections/turns.ts';
import type { Use } from '../../../src/connections/types.ts';
import { documentsModule } from '../../../src/documents/module.ts';
import { XinuError } from '../../../src/errors.ts';
import type { DaemonModule, Host } from '../../../src/host.ts';
import type { Clock } from '../../../src/ports.ts';
import type { Called } from '../../../src/tools/types.ts';
import { type CoreTools, coreTools, onClock, said, words } from '../../support/core-tools.ts';
import { httpOn } from '../../support/directory.ts';
import { type AtWork, soon, until } from '../../support/engine-start.ts';
import { sam } from '../../support/fake-auth/profiles.ts';
import type { FakeAuth } from '../../support/fake-auth/server.ts';
import { FakeGoogleDrive, FakeOneDrive } from '../../support/fake-cloud.ts';
import { FakeGoogleSheets } from '../../support/fake-sheets.ts';
import { type FixtureWeb, startFixtureWeb } from '../../support/fixture-web.ts';
import { PlainRunner } from './runner.ts';

export type Suite = 'google' | 'microsoft';
const HOSTS: Record<Suite, string[]> = {
  google: ['www.googleapis.com', 'sheets.googleapis.com'],
  microsoft: ['graph.microsoft.com', 'files.1drv.com'],
};
const READS: Record<Suite, string> = {
  google: 'https://www.googleapis.com/auth/drive.readonly',
  microsoft: 'Files.Read',
};

export interface OnlineLab extends CoreTools {
  web: FixtureWeb;
  runner: PlainRunner;
  drive: FakeGoogleDrive;
  sheets: FakeGoogleSheets;
  one: FakeOneDrive;
  /** The permissions that each service has given. */
  scopes: Record<Suite, string[]>;
  readonly cloud: CloudFiles;
  /** The accounts that wait for the owner to sign in. */
  out: Set<string>;
  /** An account of Sam with files, in the space of the runs unless another one is said. */
  account(suite: Suite, o?: { space?: string; label?: string; use?: Use }): string;
  /** What this service was asked since the last look, as `GET /path`, without what is asked for. */
  since(suite: Suite): string[];
  sheet(w: AtWork, args: JsonObject): Promise<Called>;
  /** The facts of an answer that is none of an error. */
  read(w: AtWork, args: JsonObject): Promise<JsonObject>;
  /** Reads a sheet as a bot does before it changes it, and gives its digest. */
  tag(w: AtWork, source: JsonObject): Promise<string>;
  /** Reads a sheet and changes it. */
  edit(w: AtWork, source: JsonObject, ...changes: JsonObject[]): Promise<Called>;
  /**
   * The end of an edit of which nobody can say what became of it, or null where it threw. The engine asks for it again
   * after 5 and after 30 seconds of its own clock, which nobody else moves.
   */
  unsure(edit: Promise<Called>): Promise<Called | null>;
  undo(w: AtWork, done: JsonObject): Promise<Called>;
  /** What was written at a service or prepared for it, as `POST /path`. */
  written(suite: Suite): string[];
  /** The rows of `doc_edits`. */
  edits(): Record<string, unknown>[];
  /** Set while an answer is waited for: a wait of the documents passes at once, and what is done in it is done first. */
  waits: ((ms: number) => void) | null;
  /** Runs before each request, when its turn has come and nothing of it is out. */
  turns: () => void | Promise<void>;
}
/** Real time, only for what hangs. */
const LONG = 60_000;

/** The tools for documents with files at Google and Microsoft. The sign-in is ours, and the services are the fakes. */
export async function onlineTools(t: TestContext, o: { wire?: (h: Host) => void } = {}): Promise<OnlineLab> {
  const web = await startFixtureWeb(t);
  const runner = new PlainRunner();
  const scopes: Record<Suite, string[]> = {
    google: [
      READS.google,
      ...['spreadsheets', 'drive.file'].map((s) => `https://www.googleapis.com/auth/${s}`),
    ],
    microsoft: ['Files.ReadWrite'],
  };
  const auth = (suite: Suite): FakeAuth =>
    ({ grantOf: () => ({ person: sam, scopes: scopes[suite] }) }) as unknown as FakeAuth;
  const cloud = (root: string): DaemonModule => ({
    ...{ name: 'cloud-files', core: false, requires: [] },
    wire(h) {
      const { clock } = h;
      const turns = new Turns(clock);
      const drives = new Drives(
        {
          ...{ clock, http: httpOn(t, web), quarantine: `${root}/quarantine`, store: () => h.store },
          workspace: () => h.port('workspace'),
          blobs: () => h.port('blobs'),
          connections: () => ({
            use: (id, _space, fn, signal) =>
              lab.out.has(id)
                ? Promise.reject(
                    new XinuError('needs_sign_in', 'this account waits for the owner to sign in'),
                  )
                : fn(
                    {
                      ...{ entry: () => undefined, claims: () => null },
                      async token() {
                        await lab.turns();
                        return 'a-token';
                      },
                    },
                    signal ?? new AbortController().signal,
                  ),
            turn: (id, signal, tells) => turns.next(id, signal, tells),
            quiet: (id, ms) => turns.quiet(id, ms),
            reportFailure: () => undefined,
            noteSync: () => undefined,
          }),
        },
        [googleDrive, microsoftDrive],
      );
      h.provide('cloudFiles', drives);
    },
  });
  // Only the waits of these two modules pass by themselves: the timers of the engine are left to the test.
  const passing = (clock: Clock): Clock => ({
    now: () => clock.now(),
    elapsed: () => clock.elapsed(),
    setTimer(ms, fn) {
      const timer = clock.setTimer(ms, fn);
      if (lab.waits !== null)
        setImmediate(() => {
          lab.waits?.(ms);
          void x.p.clock.advance(ms);
        });
      return timer;
    },
  });
  const x = await coreTools(t, {
    canary: () => Promise.resolve([]),
    ...(o.wire === undefined ? {} : { wire: o.wire }),
    more: (folder) =>
      [cloud(folder), documentsModule({ folder, sandbox: runner, workbooksChecked: true })].map((m) =>
        onClock(m, passing),
      ),
  });
  const drive = new FakeGoogleDrive(web, auth('google'), sam);
  const looked: Record<Suite, number> = { google: 0, microsoft: 0 };
  let n = 0;
  const lab: OnlineLab = Object.assign(x, {
    ...{ web, runner, drive, scopes, waits: null, turns: () => undefined, out: new Set<string>() },
    sheets: new FakeGoogleSheets(web, auth('google'), sam, drive),
    one: new FakeOneDrive(web, auth('microsoft'), sam),
    get cloud() {
      return x.p.port('cloudFiles');
    },
    account(suite: Suite, { space = 'work', label = `Sam at ${suite}`, use = 'read' as Use } = {}) {
      const id = `acc_01JZ${String(++n).padStart(22, '0')}`;
      x.p.tx((tx) => {
        insertRow(tx, x.p.clock, {
          ...{ id, space, kind: 'files', label, config: {}, state: 'ok' },
          connection: { service: `${suite}_files`, inForce: 1, since: 0, deadlines: [], use },
        });
      });
      return id;
    },
    since(suite: Suite) {
      const all = web.asked.filter((a) => HOSTS[suite].includes(a.host));
      const from = looked[suite];
      looked[suite] = all.length;
      return all.slice(from).map((a) => `${a.method} ${a.path.replace(/\?.*$/, '')}`);
    },
    written: (suite: Suite) =>
      web.asked
        .filter((a) => HOSTS[suite].includes(a.host) && a.method !== 'GET')
        .map((a) => `${a.method} ${decodeURIComponent(a.path.replace(/\?.*$/, ''))}`),
    sheet: (w: AtWork, args: JsonObject) => x.call(w, 'sheet', args),
    async read(w: AtWork, args: JsonObject) {
      const c = await x.call(w, 'sheet', args);
      assert.equal(c.isError, false, words(c));
      return said(c);
    },
    async tag(w: AtWork, source: JsonObject) {
      const { file } = await lab.read(w, { op: 'describe', source });
      const { tag } = file as JsonObject;
      return typeof tag === 'string' ? tag : assert.fail('no tag');
    },
    async edit(w: AtWork, source: JsonObject, ...changes: JsonObject[]) {
      const baseTag = await lab.tag(w, source);
      return x.call(w, 'sheet', { op: 'edit', source, baseTag, changes });
    },
    async unsure(edit: Promise<Called>) {
      let isOver = false;
      const end = edit
        .catch(() => null)
        .finally(() => {
          isOver = true;
        });
      const isAsked = (): boolean =>
        x.p.read((r) => r.prepare("SELECT 1 FROM actions WHERE state = 'unconfirmed'").all()).length > 0;
      await until('the engine asks what became of it', () => isOver || isAsked(), LONG);
      await soon(x.p, 'the edit ends', () => isOver, 1_000);
      return end;
    },
    undo: (w: AtWork, { editId = '' }: JsonObject) => x.call(w, 'sheet', { op: 'undo', editId }),
    edits: () => x.p.read((r) => r.prepare('SELECT * FROM doc_edits ORDER BY created_at, id').all()),
  });
  return lab;
}
