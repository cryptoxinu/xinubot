import type { Json, Labels } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { unionLabels } from '../../store/tx.ts';
import { NONE } from '../../tools/labels.ts';
import type { Store } from '../../store/index.ts';
import { type Automation, type AutomationId, type Trigger, accountOf, isTimed } from '../automation.ts';
import { type StillTrue, type TriggerParts, isByHand } from '../registries.ts';
import { whenWords } from '../words.ts';
import {
  type Confirmed,
  type SourceName,
  type TriggerSource,
  type Watch,
  findSource,
  sourceOf,
} from './port.ts';
import { dropWatched, findWatched, patchState, putWatched, watchedOfOne } from './rows.ts';

const MINUTE = 60_000;
/** A time that is over, or that a source gives again and again, makes no loop. */
const SOONEST_MS = 1000;

/** The triggers that are watched one by one. */
export const leavesOf = (t: Trigger): Trigger[] => (t.kind === 'group' ? t.any : [t]);
export const watchOf = (
  { bot, slug }: AutomationId,
  a: Automation,
  member: number,
  trigger: Trigger,
): Watch => ({
  ...{ bot, slug, a, member, trigger, space: a.delivery.space },
});
/** What the owner has not allowed, so that nothing of it starts this automation. Null: nothing like that. */
export function waitsIn(r: Reader, id: AutomationId, a: Automation): string | null {
  const lines = leavesOf(a.trigger).flatMap((leaf, i) => {
    const w = watchOf(id, a, i, leaf);
    const name = sourceNameOf(r, w);
    return (name === null ? null : findSource(name)?.waits?.(r, w)) ?? [];
  });
  return lines.length === 0 ? null : [...new Set(lines)].join('. ');
}
/** Two members of a group may name the same thing alike. */
export const prefixOf = (t: Trigger, member: number): string => (t.kind === 'group' ? `m${member}:` : '');
/** The key as its source gave it. */
export const bareKey = (key: string): string => key.replace(/^m\d+:/, '');

const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
const accountRow = (r: Reader, id: string) =>
  r.prepare('SELECT kind, space, state, paused FROM accounts WHERE id = ?').get([id]);
/** Whether its connection can be asked now. One that cannot gives a hold, and is no failure (rule 36). */
export function isWithoutAccount(r: Reader, w: Pick<Watch, 'trigger'>): boolean {
  const id = accountOf(w.trigger);
  const row = id === null ? null : accountRow(r, id);
  return row !== null && (row?.['state'] !== 'ok' || row['paused'] === 1);
}

/** Who looks at it; null for one that nobody has to look for. */
export function sourceNameOf(r: Reader, { trigger: t }: Watch): SourceName | null {
  switch (t.kind) {
    case 'message':
    case 'calendar':
      return `${t.kind}:${String(accountRow(r, t.account)?.['kind'] ?? 'none')}`;
    case 'event_source':
      return t.source.type === 'registered' ? `registered:${t.source.name}` : `event:${t.source.type}`;
    case 'cron':
    case 'once':
      return 'time';
    case 'tracker':
    case 'bot':
    case 'file':
    case 'house':
      return t.kind;
    case 'webhook':
      return `webhook:${t.hook}`;
    case 'group':
      return null;
  }
}
/** An unresolved member keeps only its own keys past the ordinary one-day limit. */
export function keepsPending(r: Reader, id: AutomationId, a: Automation, key: string): boolean {
  if (isByHand(key)) return false;
  return leavesOf(a.trigger).some((leaf, member) => {
    if (!key.startsWith(prefixOf(a.trigger, member))) return false;
    const name = sourceNameOf(r, watchOf(id, a, member, leaf));
    return name !== null && findSource(name)?.keepsPending === true;
  });
}

/** Its source, which has seen that it can watch this. Asked when a version is saved and before every look (rule 34). */
export function requireSource(r: Reader, w: Watch): { name: SourceName; source: TriggerSource } {
  const { trigger: t, space } = w;
  const account = accountOf(t);
  if (account !== null && accountRow(r, account)?.['space'] !== space)
    refuse('this account is not one of its space', 'trigger.account');
  if (t.kind === 'tracker' && t.space !== space)
    refuse('this tracker is not one of its space', 'trigger.space');
  const name = sourceNameOf(r, w);
  if (name === null)
    throw new XinuError('unsupported', `a group cannot hold a trigger of the kind "${t.kind}" yet`, {
      ...{ kind: 'not_built', field: 'trigger' },
    });
  const source = sourceOf(name);
  source.check?.(r, w);
  return { name, source };
}

/** Until when nobody asks it. Null: until it says so itself. */
export function nextLook(source: TriggerSource, w: Watch, state: unknown, now: number): number | null {
  const every = source.everyMinutes(w);
  const known = source.nextAt?.(w, state as never) ?? null;
  const at = Math.min(
    every === null ? Infinity : now + every * MINUTE,
    known === null ? Infinity : Math.max(known, now + SOONEST_MS),
  );
  return at === Infinity ? null : at;
}

const OURS: readonly SourceName[] = ['bot', 'time', 'tracker', 'house'];
/** What the owner's own things stand behind: a connection, a folder, or a program that they gave the key of a hook. */
function privateOf(t: Trigger): string | null {
  if (t.kind === 'file') return `folder:${t.path.folderId}`;
  if (t.kind === 'event_source' && t.source.type === 'file') return `folder:${t.source.path.folderId}`;
  return t.kind === 'webhook' ? `hook:${t.hook}` : accountOf(t);
}
/**
 * Whether its source says of which conversation a message is. Then nothing else of the account is in the event, and an answer
 * there tells its people nothing that they did not have.
 */
const isOfOneTalk = (name: SourceName, t: Trigger, from: string, { privateSources }: Labels): boolean =>
  (t.kind === 'message' || findSource(name)?.isExact === true) &&
  privateSources.length > 0 &&
  privateSources.every((s) => s.startsWith(`${from}/`));
/** An event from outside is untrusted, and one of the owner's own things is private, whatever its source says (rule 34). */
export function labelsFrom(name: SourceName, w: Watch, given: Labels): Labels {
  if (OURS.includes(name)) return given;
  const from = privateOf(w.trigger);
  const own = { ...NONE, untrusted: true };
  if (from === null) return unionLabels(given, own);
  const privateSources = isOfOneTalk(name, w.trigger, from, given) ? [] : [from];
  return unionLabels(given, { ...own, spaces: [w.space], private: true, privateSources });
}

interface FiredMember {
  w: Watch;
  prefix: string;
  own: string[];
  name: SourceName | null;
  source: TriggerSource | null;
}
/** Nobody has to look for a trigger without a name. Any other needs its source. */
const isAway = ({ name, source }: Pick<FiredMember, 'name' | 'source'>): boolean =>
  name !== null && source === null;
const laterOf = (all: readonly (readonly [FiredMember, StillTrue])[]): Pick<StillTrue, 'later'> => {
  const later = all.flatMap(([f, now]) => (now.later ?? []).map((k) => `${f.prefix}${k}`));
  return later.length === 0 ? {} : { later };
};
/** What holds of each member, as one answer for the whole trigger. */
const together = (all: readonly (readonly [FiredMember, StillTrue])[]): StillTrue => ({
  keys: all.flatMap(([f, now]) => now.keys.map((k) => `${f.prefix}${k}`)),
  events: all.flatMap(([, now]) => now.events ?? []),
  // A replacement stands for this member alone. Keys passed on as they are still need the start check.
  eventKeys: all.flatMap(([f, now]) => {
    if (!now.events?.length) return [];
    return f.own
      .filter((k) => !now.keys.includes(k) && !now.later?.includes(k) && (now.eventKeys?.includes(k) ?? true))
      .map((k) => `${f.prefix}${k}`);
  }),
  labels: all
    .flatMap(([{ name, w }, { labels }]) =>
      name === null || labels === undefined ? [] : [labelsFrom(name, w, labels)],
    )
    .reduce(unionLabels, NONE),
  as: Object.fromEntries(
    all.flatMap(([f, now]) => Object.entries(now.as ?? {}).map(([k, event]) => [`${f.prefix}${k}`, event])),
  ),
  ...laterOf(all),
  ...(all.some(([, now]) => now.unknown === true) ? { unknown: true } : {}),
});

/** The first look of one that was just armed. One whose source wants it at once does not wait for its first round. */
function firstLook(source: TriggerSource, w: Watch, state: unknown, now: number): number | null {
  const at = source.nextAt?.(w, state as never) ?? null;
  return at !== null && at <= now ? now : nextLook(source, w, state, now);
}

/** What the scheduler asks of every kind that is watched. A group is watched member by member. */
export function watchedParts(o: {
  store: () => Pick<Store, 'readTx' | 'tx'>;
  newArming: () => string;
  now: () => number;
}): TriggerParts {
  const each = (id: AutomationId, a: Automation, t: Trigger): Watch[] =>
    leavesOf(t).map((leaf, i) => watchOf(id, a, i, leaf));
  /** The members that fired, each with the keys as its source gave them. */
  const firedOf = (r: Reader, id: AutomationId, a: Automation, keys: readonly string[]): FiredMember[] =>
    each(id, a, a.trigger).flatMap((w) => {
      const prefix = prefixOf(a.trigger, w.member);
      const own = keys.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
      if (own.length === 0) return [];
      return [{ w, prefix, own, ...sourceIn(r, w) }];
    });
  const sourceIn = (r: Reader, w: Watch): Pick<FiredMember, 'name' | 'source'> => {
    const name = sourceNameOf(r, w);
    return { name, source: name === null ? null : findSource(name) };
  };
  /** In the transaction of its own: the watch may be another one by now, and then it begins with what is there. */
  function learn(id: AutomationId, said: readonly (readonly [FiredMember, Confirmed])[]): void {
    const news = said.flatMap(([f, { learned }]) => (learned === undefined ? [] : [{ f, learned }]));
    if (news.length === 0) return;
    o.store().tx((t) => {
      for (const { f, learned } of news) {
        const there = findWatched(t, { ...id, member: f.w.member });
        if (there === null || there.state === null || there.source !== f.name) continue;
        if (there.accountId !== accountOf(f.w.trigger)) continue;
        patchState(t, there, learned(JSON.parse(there.state) as Json));
      }
    });
  }
  return {
    firedBy: 'others',
    away(r, id, a, keys) {
      const fired = firedOf(r, id, a, keys);
      const asked =
        fired.length > 0 || !keys.some(isByHand) ? fired : each(id, a, a.trigger).map((w) => sourceIn(r, w));
      const away = asked.filter(isAway).length;
      return away === 0 ? 'none' : away === asked.length ? 'all' : 'some';
    },
    names: (r, id, a, keys) =>
      firedOf(r, id, a, keys).flatMap(({ w, own, source }) => source?.names?.(r, w, own) ?? []),
    check: (t, id, { r, a }) =>
      each(id, a, t).forEach((w) => requireSource(r, w).source.mustBeAllowed?.(r, w)),
    arm(t, s, trigger, a) {
      const replaced = watchedOfOne(t, s);
      dropWatched(t, s);
      const now = o.now();
      for (const w of each(s, a, trigger)) {
        // One whose source is gone since a restore is armed as well: its first look says what is wrong.
        const name = sourceNameOf(t, w);
        if (name === null) continue;
        const source = findSource(name);
        const accountId = accountOf(w.trigger);
        const old = replaced.find(
          (x) => x.member === w.member && x.source === name && x.accountId === accountId,
        );
        const kept =
          old === undefined || old.state === null
            ? null
            : (source?.carry?.(t, w, JSON.parse(old.state) as Json) ?? null);
        const state = kept ?? source?.begin?.(t, w);
        putWatched(
          t,
          {
            ...{ bot: s.bot, slug: s.slug, member: w.member, source: name },
            ...{ accountId, arming: o.newArming(), failures: 0 },
            state: state === undefined ? null : JSON.stringify(state),
            // What was kept is no beginning: the first look still has to say what is there now.
            nextAt:
              source === null || state === undefined || kept !== null
                ? now
                : firstLook(source, w, state, now),
          },
          now,
        );
      }
    },
    disarm: (t, s) => dropWatched(t, s),
    describe: (t, at) => leavesOf(t).map(wordsOf(at)).join(', or '),
    recheck(r, id, a, keys, when) {
      return together(
        firedOf(r, id, a, keys).map((f): [FiredMember, StillTrue] => {
          const { w, own, source } = f;
          if (isAway(f)) return [f, { keys: [], unknown: true }];
          return [f, source?.recheck?.(r, w, own, when) ?? { keys: own }];
        }),
      );
    },
    async confirm(id, a, keys, signal) {
      const fired = o.store().readTx((r) => {
        const all = firedOf(r, id, a, keys);
        // It asks with the sign-in of the account, so that is judged as before a look (rules 34 and 36).
        for (const { w } of all.filter((f) => f.source?.confirm !== undefined)) {
          requireSource(r, w);
          if (isWithoutAccount(r, w))
            throw new XinuError('tool_failed', 'its connection does not work now', { reason: 'account' });
        }
        return all;
      });
      const errors: unknown[] = [];
      const said = await Promise.all(
        fired.map(async (f): Promise<[FiredMember, Confirmed]> => {
          const { w, own, source } = f;
          if (isAway(f)) return [f, { keys: [], later: own }];
          try {
            return [f, (await source?.confirm?.(w, own, signal)) ?? { keys: own }];
          } catch (e) {
            // A member that does not answer keeps no other from its work.
            errors.push(e);
            return [f, { keys: [], later: own }];
          }
        }),
      );
      learn(id, said);
      const still = together(said);
      // Only a wholly unresolved firing waits as one. Even without a live key, settle known departures.
      if (still.keys.length === 0 && !still.events?.length && still.later?.length === keys.length) {
        if (errors.length > 0) throw errors[0];
        return { ...still, unknown: true };
      }
      return still;
    },
  };
}

const quoted = (text: string): string => `“${text}”`;
const wordsOf =
  ({ owner, r }: { owner: string; r?: Reader }) =>
  (t: Trigger): string => {
    const account = (id: string): string => {
      const label = r?.prepare('SELECT label FROM accounts WHERE id = ?').get([id])?.['label'];
      return typeof label === 'string' && label !== '' ? quoted(label) : 'the connection';
    };
    const placed = ({ folderId, relPath }: { folderId: string; relPath: string }): string => {
      const label = r?.prepare('SELECT label FROM folders WHERE id = ?').get([folderId])?.['label'];
      const folder = typeof label === 'string' ? `the folder ${quoted(label)}` : 'a folder of yours';
      return relPath === '' ? folder : `${quoted(relPath)} in ${folder}`;
    };
    if (isTimed(t)) return whenWords(t, owner);
    switch (t.kind) {
      case 'message':
        return `when a message comes in ${account(t.account)}${matching(t.filter)}`;
      case 'calendar': {
        const at = [
          ...(t.before === true ? [t.offset === 0 ? 'when it begins' : `${long(t.offset)} before`] : []),
          ...(t.after === true ? [t.offset === 0 ? 'when it ends' : `${long(t.offset)} after`] : []),
        ];
        return `around each event in ${account(t.account)}${at.length === 0 ? '' : `: ${at.join(' and ')}`}`;
      }
      case 'tracker': {
        const { op, field, equals } = t.when;
        const only =
          field === undefined
            ? ''
            : ` and ${field}${equals === undefined ? ' changes' : ` is ${quoted(equals)}`}`;
        return `when a row of ${quoted(t.collection)} is ${op}${only}`;
      }
      case 'bot':
        return `when the bot ${quoted(t.bot)} ${DID[t.event]}`;
      case 'file':
        return `when something changes at ${placed(t.path)}`;
      case 'event_source': {
        const { source: from } = t;
        if (from.type === 'registered') {
          const own = r === undefined ? undefined : findSource(`registered:${from.name}`)?.describe?.(r, t);
          return own ?? `when ${quoted(from.name)} says so`;
        }
        const what = from.type === 'web' ? from.url : placed(from.path);
        return `when ${what} ${SEEN[t.state]}, looked at every ${long(from.everyMinutes)}${matching(t.filter ?? [])}`;
      }
      case 'house':
        return (r && findSource('house')?.describe?.(r, t)) ?? 'when something happens at home';
      case 'webhook':
        return `when another program calls ${quoted(t.hook)}`;
      case 'group':
        return 'when any of its sources says so';
    }
  };
const DID = {
  run_succeeded: 'has done its work',
  run_failed: 'could not do its work',
  task_done: 'has finished a task',
} as const;
const SEEN = { changed: 'changes', new_items: 'has something new', crossed: 'crosses a value' } as const;
const OPS = { contains: 'contains', equals: 'is', above: 'is above', below: 'is below' } as const;
const matching = (
  filter: readonly { field: string; op: keyof typeof OPS; value: string | number }[],
): string =>
  filter.length === 0
    ? ''
    : ` and ${filter.map((f) => `${f.field} ${OPS[f.op]} ${typeof f.value === 'number' ? f.value : quoted(f.value)}`).join(' and ')}`;
/** Minutes, as people say them. */
export function long(minutes: number): string {
  const [n, unit] =
    minutes > 0 && minutes % 1440 === 0
      ? [minutes / 1440, 'day']
      : minutes > 0 && minutes % 60 === 0
        ? [minutes / 60, 'hour']
        : [minutes, 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}
