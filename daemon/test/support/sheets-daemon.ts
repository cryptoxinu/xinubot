import assert from 'node:assert/strict';
import { systemClock } from '../../src/clock.ts';
import { GOOGLE_CLIENT } from './connections-start.ts';
import { PROFILES, sam, startAuth } from './fake-auth/profiles.ts';
import type { FakeAuth } from './fake-auth/server.ts';
import { FakeGoogleDrive } from './fake-cloud.ts';
import { FakeGoogleSheets } from './fake-sheets.ts';
import type { FixtureWeb } from './fixture-web.ts';
import { GOOGLE_SECRET, connectPart, signInOn } from './mail-daemon.ts';
import type { WholeDaemon } from './whole-daemon.ts';

/** The sign-in of Google with the Drive and the sheets of Sam behind it, on the internet of a test. */
export interface SheetsWorld {
  auth: FakeAuth;
  drive: FakeGoogleDrive;
  sheets: FakeGoogleSheets;
}
export function sheetsWorld(web: FixtureWeb): SheetsWorld {
  const auth = startAuth(web, systemClock, PROFILES.google);
  auth.clients.set(GOOGLE_CLIENT, GOOGLE_SECRET);
  const drive = new FakeGoogleDrive(web, auth, sam);
  return { auth, drive, sheets: new FakeGoogleSheets(web, auth, sam, drive) };
}
/** What the owner does on the phone to connect their files and to let bots edit them. Gives the id of the account. */
export async function connectSheets(d: WholeDaemon, { auth }: SheetsWorld): Promise<string> {
  for (const name of ['connections', 'cloud-files', 'documents'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  const { part } = await connectPart(d, auth, 'google_files', sam, 'personal');
  await signInOn(d, auth, part, sam, { use: 'read_write' });
  return part;
}
