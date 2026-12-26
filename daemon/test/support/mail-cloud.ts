import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { sam } from './fake-auth/profiles.ts';
import { MailBox } from './fake-mail/box.ts';
import { type FakeImap, startImap } from './fake-mail/imap.ts';
import { type MailTest, caughtUp, mailStart } from './mail-start.ts';
import { inTime } from './mcp-start.ts';

const DAY = 24 * 60 * 60_000;

/** Apple's own domain, which tells where the mail lies. */
export const ADDRESS = ['sam.doe', 'icloud.com'].join('@');
export const PASSWORD = 'abcd-efgh-ijkl-mnop';
export interface Cloud {
  x: MailTest;
  imap: FakeImap;
  box: MailBox;
  /** Connects it on the page, as the owner does. */
  connect: (entries?: Record<string, string>) => Promise<string>;
}
/** Somebody whose mail lies with Apple. Whatever a test does, nothing may be changed there. */
export async function cloud(t: TestContext): Promise<Cloud> {
  const x = await mailStart(t);
  const imap = await startImap(t, x.web);
  const box = new MailBox({ ...sam, id: 'person-cloud', email: ADDRESS });
  imap.users.set('sam.doe', { password: PASSWORD, box });
  const connect = async (entries: Record<string, string> = {}): Promise<string> => {
    const { id } = await x.add('imap_mail', { space: 'work' });
    await x.enter(id, { address: ADDRESS, password: PASSWORD, ...entries });
    const said = await inTime(x, x.check(id));
    assert.equal(said.status, 'connected', JSON.stringify(said));
    await caughtUp(x, id);
    return id;
  };
  return { x, imap, box, connect };
}
export const cloudTest = (name: string, fn: (c: Cloud, id: string) => Promise<void>): void =>
  void test(name, async (t) => {
    const c = await cloud(t);
    c.box.put({ subject: 'Welcome', at: c.x.clock.now() - 40 * DAY });
    await fn(c, await c.connect());
    assert.deepEqual(c.imap.writes(), [], 'something was changed there');
    // The password is in the Keychain, and in nothing that is written down.
    assert.ok(!c.x.written().includes(PASSWORD));
  });
