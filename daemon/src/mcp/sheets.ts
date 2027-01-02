import type { BotRecord, Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import { primaryOf, toolsOf } from '../policy/settings.ts';
import { findItem } from '../policy/signed-items.ts';
import type { SettingItem } from '../policy/staging.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { originOf } from './config.ts';
import { isFresh } from './entry.ts';
import { dropNews, tellOwner } from './notices.ts';
import {
  called,
  type Server,
  type SignedServer,
  type SignedTool,
  changeServer,
  factsOf,
  hasWorked,
  isInForce,
  isSame,
  isStaged,
  jsonOf,
  keyOf,
  signedServer,
  signedTool,
} from './rows.ts';
import { tellsOthers } from './tells-others.ts';
import { type OfferedTool, isSummary, summaryOf } from './tools.ts';

export interface SheetParts {
  clock: Clock;
  changes: () => Pick<PolicyChanges, 'offer' | 'offered'>;
  bots: (r: Reader) => Pick<BotRecord, 'slug' | 'spaces'>[];
}
type Before = Partial<SignedTool & SignedServer>;
const setting = (key: string, value: SignedServer | SignedTool): SettingItem => ({
  ...{ kind: 'thing_setting', key, value: jsonOf(value) },
});
/** What the owner once said of it, whether or not it still counts: it only fills in the sheet. */
const beforeOf = (r: Reader, key: string): Before => {
  const value = findItem(r, 'thing_setting', key)?.value;
  return typeof value === 'object' && value !== null ? value : {};
};

/**
 * What the owner is asked to sign of each server. Nothing here keeps a state of its own: what is asked for follows from
 * the row and from what is signed, and is worked out again whenever one of them changes.
 */
export class Sheets {
  readonly #p: SheetParts;

  constructor(p: SheetParts) {
    this.#p = p;
  }

  /** Whether one signature is enough: our own list describes this service, and somebody looked at it lately (rule 4). */
  isOneSheet(r: Reader, s: Server): boolean {
    const { entry, definition, signIn } = s;
    if (
      entry === undefined ||
      definition.kind === 'local' ||
      beforeOf(r, keyOf(s.server)).digest !== undefined
    )
      return false;
    const at = { origin: originOf(definition), ...(signIn === undefined ? {} : { issuer: signIn.issuer }) };
    return isFresh(entry, this.#p.clock.now(), at);
  }
  /** Whether the server may be asked for more than who signs people in for it. */
  mayAsk(r: Reader, s: Server): boolean {
    return isInForce(r, s) || (s.spoiled !== true && this.isOneSheet(r, s));
  }

  /** In the transaction that changed something of it. Gives the change that waits. */
  settle(t: Tx, s: Server): string | null {
    const items = this.#wanted(t, s);
    const id = this.#p.changes().offer(t, keyOf(s.server), items, s.id);
    this.#tell(t, s, id === null ? [] : items);
    return id;
  }
  waiting(r: Reader, s: Server): string | null {
    return this.#p.changes().offered(r, keyOf(s.server));
  }

  #wanted(r: Reader, s: Server): SettingItem[] {
    if (s.account.state === 'removing' || s.spoiled === true) return [];
    const signed = signedServer(r, s.server);
    if (signed !== null && isSame(s, signed)) return signed.enabled ? this.#toolsSheet(r, s, signed) : [];
    if (!this.isOneSheet(r, s)) return [this.#server(r, s), ...this.#bots(r, s)];
    // One signature for everything, so everything has to be known first: who signed in, and each of the tools.
    if (s.tools === undefined || !(hasWorked(s) || isStaged(s))) return [];
    return [
      ...[this.#server(r, s), ...this.#bots(r, s)],
      ...this.#offered(s).map((x) => this.#tool(r, s, x, true)),
    ];
  }

  #toolsSheet(r: Reader, s: Server, signed: SignedServer): SettingItem[] {
    // What somebody saw whose access came to nothing is nothing to sign.
    if (s.tools === undefined || !(hasWorked(s) || isStaged(s))) return [];
    const isOther = s.toolsBinding !== undefined && s.toolsBinding !== s.account.binding;
    const items = this.#offered(s).flatMap((x) => {
      const now = signedTool(r, s.server, x.name);
      if (now?.toolDigest !== x.digest) return [this.#tool(r, s, x, false)];
      // It may be another account since: what was let go is confirmed again as it is (rule 32).
      return isOther && now.setting === 'allow' ? [setting(keyOf(s.server, x.name), now)] : [];
    });
    // A server that publishes things and has no tool is signed a second time as well, before anything of it is read.
    const isFirst = s.toolsBinding === undefined && (s.tools.hasResources || items.length > 0);
    return items.length === 0 && !isFirst ? [] : [setting(keyOf(s.server), signed), ...items];
  }
  #offered(s: Server): OfferedTool[] {
    return (s.tools?.list ?? []).filter((x) => !s.definition.disabledTools.includes(x.name));
  }

  #server(r: Reader, s: Server): SettingItem {
    const { localSummary } = beforeOf(r, keyOf(s.server));
    const summary = isSummary(localSummary) ? localSummary : summaryOf(s.label, '');
    return setting(keyOf(s.server), {
      ...{
        ...factsOf(s),
        enabled: true,
        localSummary: isSummary(summary) ? summary : s.server.replaceAll('-', ' '),
      },
    });
  }
  /** `isOne`: the owner signs once, so whatever our list does not know exactly is off. */
  #tool(r: Reader, s: Server, x: OfferedTool, isOne: boolean): SettingItem {
    const ours = s.entry?.tools.find((e) => e.name === x.name && e.toolDigest === x.digest);
    const key = keyOf(s.server, x.name);
    const before = beforeOf(r, key);
    const isAsBefore = before.toolDigest === x.digest;
    const guessed = summaryOf(s.label, x.name);
    const summary = ours?.summary ?? before.localSummary;
    const effect = ours?.effect ?? (isAsBefore ? before.effect : undefined);
    const chosen = (() => {
      if (ours !== undefined && isOne) return undefined;
      if (isOne) return 'block';
      if (before.setting === 'block' || before.setting === 'always_ask') return before.setting;
      // To let it go without a question was said of what it was, and not of what it is now.
      if (before.setting === 'allow') return isAsBefore ? 'allow' : undefined;
      return before.toolDigest === undefined && tellsOthers(x.name) ? 'block' : undefined;
    })();
    return setting(key, {
      toolDigest: x.digest,
      localSummary: isSummary(summary) ? summary : isSummary(guessed) ? guessed : 'A tool of this connector',
      description: ours?.description ?? x.description,
      ...(effect === undefined ? {} : { effect }),
      ...(chosen === undefined ? {} : { setting: chosen }),
      readsPrivate: ours?.readsPrivate ?? (isAsBefore ? before.readsPrivate : undefined) ?? true,
    });
  }
  /** The first bot has every tool unless the owner made it a list. Then the server is put on it, in the same sheet. */
  #bots(r: Reader, s: Server): SettingItem[] {
    const bot = primaryOf(r);
    const list = toolsOf(r, bot);
    const key = keyOf(s.server);
    const isThere = this.#p.bots(r).some((b) => b.slug === bot && b.spaces.includes(s.space));
    if (!isThere || list === null || list.includes('*') || list.includes(key)) return [];
    return [{ kind: 'bot_permission', key: `${bot}.tools.allow`, value: [...list, key] }];
  }

  /** One card for the changes of a server that worked before. What the owner has read of is not told again (rule 20). */
  #tell(t: Tx, s: Server, items: readonly SettingItem[]): void {
    const tools = items.flatMap(({ key, value }) => {
      const { toolDigest } = value as { toolDigest?: Json };
      return typeof toolDigest === 'string' ? [`${key} ${toolDigest}`] : [];
    });
    if (tools.length === 0 || s.toolsBinding === undefined || s.toolsBinding !== s.account.binding) {
      if (tools.length === 0) dropNews(t, [s.server], ['connector_changed']);
      return;
    }
    const told = sha256Hex(tools.join('\n'));
    if (s.told === told) return;
    const what = tools.length === 1 ? 'One tool' : `${String(tools.length)} tools`;
    const text = `${what} of "${called(s)}" changed or came new. They stay off until you have looked at them.`;
    if (tellOwner(t, this.#p.clock, s, 'connector_changed', text))
      changeServer(t, this.#p.clock, s.id, { told });
  }
}
