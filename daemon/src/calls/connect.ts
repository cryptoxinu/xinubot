import { changeRow } from '../connections/rows.ts';
import { ConnectionError } from '../connections/oauth.ts';
import type { Account, ConnectionDescriptor, Credentials } from '../connections/types.ts';
import { healthOf } from '../connectors/shared/suite-part.ts';
import type { Clock } from '../ports.ts';
import { AccountClosed, type Carrier, type Lent } from './lines/carrier.ts';
import { serviceOf } from './lines/exchange.ts';
import type { VoiceMaker } from './voices/port.ts';

const LOOK_MS = 15_000;

/** What the owner enters beside the key, as it stands in the row: none of it is a secret. */
export interface LineEntries {
  publicKey: string;
  outside: URL;
}
/** Null: something is missing, or is not what it has to be. */
export function entriesOf(said: (name: string) => unknown): LineEntries | null {
  const [publicKey, outside] = [said('publicKey'), said('outside')];
  if (typeof publicKey !== 'string' || Buffer.from(publicKey, 'base64').length !== 32) return null;
  const url = typeof outside === 'string' ? URL.parse(outside.trim()) : null;
  return url?.protocol === 'https:' && url.pathname === '/' && url.username === '' && url.search === ''
    ? { publicKey, outside: url }
    : null;
}
export const entriesIn = (a: Account): LineEntries | null => entriesOf((name) => a.config[name]);

/** For one look at the service. */
async function during<T>(clock: Clock, c: Credentials, work: (l: Lent) => Promise<T>): Promise<T> {
  const late = new AbortController();
  const timer = clock.setTimer(LOOK_MS, () => late.abort());
  const signal = c.signal === undefined ? late.signal : AbortSignal.any([c.signal, late.signal]);
  try {
    return await work({ c, signal });
  } catch (e) {
    if (e instanceof AccountClosed) throw new ConnectionError('key_rejected');
    if (e instanceof ConnectionError) throw e;
    throw new ConnectionError('server_unreachable');
  } finally {
    timer.cancel();
  }
}

/** The phone service. A key alone calls nobody: the owner signs its sheet under Calls. */
export function lineConnection(clock: Clock, carrier: Carrier): ConnectionDescriptor {
  const look = (c: Credentials): Promise<string[]> =>
    during(clock, c, async (l) => (await carrier.facts(l)).numbers);
  return {
    ...{ id: carrier.id, accountKind: 'phone_line', name: carrier.name, group: 'other', route: 'built_in' },
    ...{ signIn: 'key', isUntried: true, mayUse: () => false },
    can: { reads: ['the state of the calls that go through it'], asks: ['calls a business'] },
    entries: [
      { name: 'token', label: 'API key', secret: true },
      { name: 'app', label: 'ID of the Voice API application', secret: false },
      { name: 'publicKey', label: 'Public key of the account', secret: false },
      { name: 'outside', label: 'Address from outside that leads to this Mac (https://…)', secret: false },
    ],
    keyPage: 'https://portal.telnyx.com/#/app/api-keys',
    note: 'In Telnyx, assign your number to the application and set its webhook to your public address followed by /v1/phone/events. Sign under Calls before use. Use prepaid credit and leave automatic top-up off. If this Mac stops, a call can continue until the caller hangs up.',
    removeBy: 'delete the API key in the Telnyx portal. The number costs money until you give it back there.',
    granted: (_a, _c, _scopes, use) => Promise.resolve(use === 'read' ? 'yes' : 'no'),
    identity: (_a, c) =>
      Promise.try(() => {
        const { publicKey } = entriesOf((name) => c.entry(name)) ?? missing();
        return { service: carrier.id, principal: publicKey, shown: carrier.name };
      }),
    async proof(a, c) {
      const { publicKey, outside } = entriesOf((name) => c.entry(name)) ?? missing();
      const numbers = await look(c);
      const n = numbers.length;
      return {
        account: carrier.name,
        item: n === 0 ? 'It has no number yet.' : `${String(n)} ${n === 1 ? 'number' : 'numbers'} there`,
        keep: (t) => void changeRow(t, clock, a.id, { config: { publicKey, outside: outside.href } }),
      };
    },
    health: (_a, c) => healthOf(() => look(c)),
  };
}
const missing = (): never => {
  throw new ConnectionError('key_missing');
};

/** One key for each voice, apart from the keys of the models: what a call costs is seen on its own. */
export function voiceConnection(clock: Clock, maker: VoiceMaker): ConnectionDescriptor {
  const look = (c: Credentials): Promise<void> =>
    during(clock, c, async (l) => {
      if (!(await maker.isGood(l))) throw new ConnectionError('key_rejected');
    });
  const id = serviceOf(maker.id);
  return {
    ...{ id, accountKind: 'call_voice', name: `${maker.name} for calls`, group: 'other', route: 'built_in' },
    ...{ signIn: 'key', isUntried: true, mayUse: () => false },
    can: { reads: ['what is said in your calls, while they run'], asks: [] },
    entries: [{ name: 'token', label: 'API key', secret: true }],
    ...{ keyPage: maker.keyPage, note: maker.note, removeBy: 'delete the key where you made it.' },
    granted: (_a, _c, _scopes, use) => Promise.resolve(use === 'read' ? 'yes' : 'no'),
    identity: () => Promise.resolve({ service: id, principal: maker.id, shown: maker.name }),
    async proof(_a, c) {
      await look(c);
      return { account: maker.name, item: `It speaks with ${maker.model}.` };
    },
    health: (_a, c) => healthOf(() => look(c)),
  };
}
