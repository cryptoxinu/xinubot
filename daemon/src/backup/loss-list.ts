import type { LossItem } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';

/** The steps of `docs/operations/loss-export-retirement.md`, for a lost host, in their order. */
export const STEP = {
  host: 1,
  relay: 2,
  web_session: 3,
  suite: 4,
  account: 5,
  key: 6,
  vault: 7,
  vendor: 8,
  node: 8,
  device: 9,
} as const;

/** Everything to end when this Mac is lost: names and places, never a value. Each lane adds its own (rule 37). */
export class LossList {
  readonly #sources: (() => LossItem[])[] = [];
  #open = true;

  source(fn: () => LossItem[]): void {
    if (!this.#open) throw new XinuError('conflict', 'a source came after the list had closed');
    this.#sources.push(fn);
  }
  close(): void {
    this.#open = false;
  }
  list(): LossItem[] {
    return this.#sources
      .flatMap((fn) => fn())
      .sort((a, b) => a.step - b.step || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  }
}

const WHERE: Readonly<Record<string, string>> = {
  suite: 'the security page of this account',
  telegram: 'BotFather, or the devices of this Telegram account',
  site: 'the website of this login',
  provider: 'the console of this provider',
  mcp: 'the service behind this connection',
};
const ACCOUNT_STEP: Readonly<Record<string, number>> = {
  suite: STEP.suite,
  site: STEP.vault,
  provider: STEP.key,
};
const THIS_MAC = new Set([
  'apple_messages',
  'apple_contacts',
  'apple_calendar',
  'apple_reminders',
  'apple_notes',
]);

/**
 * What the daemon itself knows: accounts, a suite once without its parts, and the devices that are paired. A site
 * without an address is a public service, where nothing has to be ended.
 */
export function ownLosses(store: Store): LossItem[] {
  return store.readTx((r) => {
    const accounts = r
      .prepare(
        `SELECT kind, label, json_extract(config, '$.provider.keyName') AS key FROM accounts
         WHERE state <> 'removing' AND json_extract(config, '$.connection.suite') IS NULL
           AND NOT (kind = 'site' AND origin_url IS NULL) ORDER BY id`,
      )
      .all()
      .filter((a) => !THIS_MAC.has(String(a['kind'])))
      .map((a): LossItem => {
        const kind = String(a['kind']);
        const where = WHERE[kind] ?? 'the security page of this service';
        const key = typeof a['key'] === 'string' ? ` (kept here as ${a['key']})` : '';
        return { step: ACCOUNT_STEP[kind] ?? STEP.account, kind, name: String(a['label']) + key, where };
      });
    const devices = r
      .prepare("SELECT kind, name FROM devices WHERE state = 'enrolled' ORDER BY id")
      .all()
      .map((d): LossItem => {
        const node = d['kind'] === 'node';
        return {
          ...{
            step: node ? STEP.node : STEP.device,
            kind: node ? 'node' : 'device',
            name: String(d['name']),
          },
          where: 'pair it again with the new host',
        };
      });
    const pushes = r.prepare('SELECT 1 FROM push_tokens LIMIT 1').get() !== undefined;
    const push: LossItem = {
      step: STEP.key,
      kind: 'push',
      name: 'push.apns',
      where: 'the keys of the developer account',
    };
    return [...accounts, ...(pushes ? [push] : []), ...devices];
  });
}
