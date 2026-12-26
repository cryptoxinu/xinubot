import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { endItem, primaryKeys } from '../policy/bot-items.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../policy/registries.ts';
import { FIRST_BOT, MODES, toolsUnset } from '../policy/settings.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { isToolName, withRights } from './bot-file.ts';
import type { Actor, HomeFile, HomeRepo } from './home-repo.ts';
import { SPACES, isSpace } from './names.ts';
import { type Rights, rightAt, rightKey, rightsOf } from './rights.ts';
import type { Roster } from './roster.ts';
import { providersOf, writeAccounts, writeProviders } from './space-files.ts';

const MAX_LIST = 100;

export interface RightsParts {
  clock: Clock;
  home: () => HomeRepo;
  roster: Roster;
  /** Whether this is a tool of ours that is looked up when it is asked for. */
  isDeferred: (tool: string) => boolean;
  /** Ends the runs that a bot has no right to any more. */
  endRuns: (t: Tx) => void;
}

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};
function names(v: Json, field: string, is: (x: string) => boolean): string[] {
  const all = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  if (!Array.isArray(v) || all.length < v.length || all.length > MAX_LIST || new Set(all).size < all.length)
    return wrong(field, 'is a list of different names');
  return all.every(is) ? all : wrong(field, 'names something that is not there');
}

/** What of a bot's rights the owner may sign, and what follows when it is signed: the files say it and its runs keep to it. */
export class RightsChange {
  readonly #o: RightsParts;

  constructor(o: RightsParts) {
    this.#o = o;
  }

  /** In `wire`. */
  register(): void {
    const after = (t: Tx, items: readonly ChangedItem[], deviceId: string): void =>
      this.#after(t, items, deviceId);
    onPolicyChange('bot_permission', { check: (t, i, all) => this.#check(t, i, all), after });
    onPolicyChange('provider_entry', {
      after: (t, _, deviceId) => void this.copy(t, { kind: 'owner', deviceId }),
    });
    onPolicyConfirm(...(['bot_permission', '', () => undefined] as const), (item, all, r) =>
      toolsAfter(r, (item as unknown as ChangedItem).key, all),
    );
  }

  #check(t: Tx, { key, value }: ChangedItem, all: readonly ChangedItem[]): void {
    const at = rightAt(key);
    if (at === null) return wrong('key', 'names no right of a bot');
    const { bot, right } = at;
    const there = this.#o.roster.find(t, bot);
    if (there === null) throw new XinuError('not_found', 'there is no such bot', { bot });
    if (right === 'primary') {
      if (value !== true) wrong('primary', 'moves when another bot is made the primary one');
      const getsSpace = all.some((i) => i.key === rightKey(bot, 'spaces') && i.value !== null);
      if (there.state !== 'active' && !(there.file?.archived === false && getsSpace))
        throw new XinuError('conflict', 'this bot is not at work', { bot });
      return;
    }
    if (value === null) {
      // Back to what a bot has that nobody gave anything. Only the first one has spaces then.
      if (right === 'spaces' && bot !== FIRST_BOT) wrong('spaces', 'names at least one space');
      return;
    }
    if (right === 'mode') {
      if (!(MODES as readonly Json[]).includes(value)) wrong('mode', `is ${MODES.join(', ')}`);
    } else if (right === 'spaces') {
      if (names(value, 'spaces', isSpace).length === 0) wrong('spaces', 'names at least one space');
    } else if (right === 'allow') names(value, 'tools.allow', isToolName);
    else if (right === 'pinned') {
      // The words of a tool that a server brings are not ours, so none of them stands in every prompt (R-115).
      if (names(value, 'tools.pinned', this.#o.isDeferred).length > 2)
        wrong('tools.pinned', 'holds two at most');
    } else names(value, 'peers_readable', (x) => x !== bot && this.#o.roster.find(t, x) !== null);
  }

  #after(t: Tx, items: readonly ChangedItem[], deviceId: string): void {
    const primary = items.filter((i) => rightAt(i.key)?.right === 'primary').map((i) => i.key);
    if (primary.length > 1) wrong('primary', 'is one bot');
    if (primary.length === 1)
      for (const key of primaryKeys(t))
        if (key !== primary[0]) endItem(t, key, { deviceId, at: this.#o.clock.now() });
    for (const { key } of items) {
      const at = rightAt(key);
      // The next call of a tool is judged by the mode of the run. What another bot began keeps to what that one gave it.
      if (at?.right === 'mode') {
        const { mode } = rightsOf(t, at.bot);
        const wider = MODES.slice(MODES.indexOf(mode) + 1);
        t.prepare(
          `UPDATE runs SET mode = ?1 WHERE bot = ?2 AND state IN ('queued', 'running', 'needs_owner')
           AND (link IS NULL OR mode IN (SELECT value FROM json_each(?3)))`,
        ).run([mode, at.bot, JSON.stringify(wider)]);
      }
    }
    this.#o.endRuns(t);
    this.copy(t, { kind: 'owner', deviceId });
  }

  /** Writes into the files what the policy and the accounts say now. One commit, or none when they say it already. */
  copy(t: Tx, actor: Actor): void {
    const files = this.#copies(t);
    if (files.length === 0) return;
    const origin = actor.kind === 'owner' ? 'owner' : 'system';
    this.#o.home().commitIn(t, { verb: 'edit', files, actor, origin });
  }
  #copies(r: Reader): HomeFile[] {
    const view = this.#o.home().view(r);
    if (view === null) return [];
    const files: HomeFile[] = [];
    const put = (path: string, text: string): void => {
      if (view.read(path) !== text) files.push({ path, text });
    };
    for (const { slug, file, rights } of this.#o.roster.all(r)) {
      const path = `bots/${slug}/BOT.yaml`;
      const text = view.read(path);
      if (file === null || text === null) continue;
      put(path, withRights(text, { rights, archived: file.archived }));
      for (const space of rights.spaces) {
        const memory = `bots/${slug}/memory/${space}/MEMORY.md`;
        if (view.read(memory) === null) files.push({ path: memory, text: '' });
      }
    }
    for (const space of SPACES) {
      put(`spaces/${space}/providers.yaml`, writeProviders(providersOf(r, space)));
      put(`spaces/${space}/accounts.yaml`, writeAccounts(r, space));
    }
    return files;
  }
}

/** What a bot would have after the change, for the automations whose digest it alters (rule 33). */
function toolsAfter(
  r: Reader,
  key: string,
  all: readonly ChangedItem[],
): { bot: string; tools: string[]; mode: string } | null {
  const at = rightAt(key);
  if (at === null || (at.right !== 'allow' && at.right !== 'mode')) return null;
  const now = rightsOf(r, at.bot);
  /** With what the bot has of which nothing is said, when the change takes the item away. */
  const next = <K extends keyof Rights>(right: K, unset: Rights[K]): Rights[K] => {
    const item = all.find((i) => i.key === rightKey(at.bot, right));
    return item === undefined ? now[right] : ((item.value ?? unset) as Rights[K]);
  };
  return { bot: at.bot, tools: next('allow', toolsUnset(at.bot)) ?? ['*'], mode: next('mode', 'ask') };
}
