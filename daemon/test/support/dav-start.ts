import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { type CalendarTest, calendarStart } from './calendar-start.ts';
import { type Collection, FakeDav } from './fake-dav.ts';
import { inTime } from './mcp-start.ts';

/** Apple's own domain, which tells where the calendars lie. */
export const ADDRESS = ['sam.doe', 'icloud.com'].join('@');
export const PASSWORD = 'abcd-efgh-ijkl-mnop';
export const VIENNA = 'DTSTART;TZID=Europe/Vienna:';

export interface DavTest {
  x: CalendarTest;
  dav: FakeDav;
  /** The owner's usual calendar, which nobody else sees. */
  home: Collection;
  /** Connects it on the page, as the owner does. */
  connect: (service?: 'dav' | 'dav_contacts', entries?: Record<string, string>) => Promise<string>;
}
/** Somebody whose calendars and address book lie with Apple. */
export async function davStart(t: TestContext): Promise<DavTest> {
  const x = await calendarStart(t);
  const dav = new FakeDav(x.web);
  Object.assign(dav, { user: ADDRESS, password: PASSWORD, addresses: [ADDRESS] });
  const home = dav.calendar('Home', { sharedWith: [] });
  return {
    ...{ x, dav, home },
    async connect(service = 'dav', entries = {}) {
      const { id } = await x.add(service, { space: 'work' });
      await x.enter(id, { address: ADDRESS, password: PASSWORD, ...entries });
      const said = await inTime(x, x.check(id));
      assert.equal(said.status, 'connected', JSON.stringify(said));
      for (let n = 0; x.account(id).config['address'] === undefined; n += 1) {
        assert.ok(n < 200, 'nobody learns whose account it is');
        await new Promise((resolve) => setTimeout(resolve, 10));
        await x.clock.advance(100);
      }
      dav.asked.length = 0;
      return id;
    },
  };
}
