import type { CardRecord, JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { UsageReport } from '../engine/types.ts';
import { ALL, type Scope, UNATTENDED, costBy, ofAutomation, ofBot, shownTo, spent } from '../engine/usage.ts';
import { daysUpTo, periodsNow } from '../engine/periods.ts';
import { dayStart, ownerZone } from '../engine/zone.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { Visibility } from '../gateway/private.ts';
import { visibleInHealth } from '../runtime/antigravity-plan/open.ts';
import type { Host } from '../host.ts';
import { accountWords } from '../model-control/account-pool.ts';
import { type Row, THREAD_OF_PROPOSAL, cardRecord, cardWaits } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { textOf } from './rows.ts';
import { amountText } from './source-query.ts';
import { type Held, type Read, type SourceContext, registerViewSource } from './source-registry.ts';

/**
 * What the screens of the owner show, as rows of a view (L25a, rule 54): what was spent, how the parts are, and how many
 * things wait. Each source answers for the space of its view alone, and leaves out what is private to a device that the
 * conversation of the view is not private to. None of them gives a word of a message, a card, a proposal or a title.
 */
export function registerStateSources(host: Host): void {
  registerViewSource('usage', {
    fields: {
      show: { enum: ['days', 'bots', 'providers', 'limits', 'accounts'] },
      days: { type: 'integer', minimum: 1, maximum: MOST_DAYS },
    },
    // No tool reads these rows. A run that was given a list of tools therefore cannot read them through a view.
    right: { tool: 'usage', operation: 'read' },
    read: readUsage,
    changedOn: ['usage.recorded'],
    touches: (_, { runId }, { space }) =>
      host.store.readTx((r) => {
        const run = r.prepare('SELECT thread_id FROM runs WHERE id = ?').get([textOf(runId)]);
        return isSharedIn(r, idAt(run, 'thread_id'), space);
      }),
  });
  registerViewSource('health', {
    fields: {},
    right: { tool: 'health', operation: 'read' },
    read: readHealth,
    changedOn: ['health.changed'],
    touches: (_, { component }, { space }) =>
      host.store.readTx((r) => partOf(r, textOf(component), space) !== null),
  });
  registerViewSource('waiting', {
    fields: {},
    right: { tool: 'inbox', operation: 'read' },
    read: readWaiting,
    changedOn: [
      ...(['card.created', 'card.updated', 'proposal.created', 'proposal.resolved'] as const),
      ...(['automation.changed', 'thread.updated'] as const),
    ],
    touches: (_, event, { space }) => host.store.readTx((r) => movesWaiting(r, event, space)),
  });
}

/** The id in a column, or the empty text, which is the id of nothing. */
const idAt = (row: Row | undefined, column: string): string => {
  const id = row?.[column];
  return typeof id === 'string' ? id : '';
};
/** The device that a conversation is private to. The empty text is no device, so what is private to any stays out. */
function deviceOf(r: Reader, threadId: string): string {
  const row = r.prepare('SELECT private_to FROM threads WHERE id = ?').get([threadId]);
  return idAt(row, 'private_to');
}
/** An event does not say who looks at a view, so one of a private conversation tells no view. A look reads all anew. */
const isSharedIn = (r: Reader, threadId: string, space: string): boolean =>
  r
    .prepare('SELECT 1 FROM threads WHERE id = ? AND space = ? AND private_to IS NULL')
    .get([threadId, space]) !== undefined;

const labelsOf = (space: string, source: string): Labels => ({
  ...{ ...NONE, private: true, spaces: [space], privateSources: [source] },
});
/** The same for the same row, and short enough for the id of one. */
const idOf = (...parts: string[]): string => `r${sha256Hex(JSON.stringify(parts)).slice(0, 20)}`;

interface Who {
  /** Empty for all that were removed. */
  slug: string;
  name: string;
}
const REMOVED: Who = { slug: '', name: 'A removed bot' };
/** Names a bot as it is called now. One that was removed keeps its money and not its name. */
function naming(r: Reader, host: Host): (slug: string) => Who {
  const roster = host.optional('roster');
  const known = new Map<string, Who>();
  return (slug) => {
    const there = known.get(slug);
    if (there !== undefined) return there;
    const bot = roster === null ? undefined : roster.find(r, slug);
    const who = bot === null ? REMOVED : { slug, name: bot?.file?.name ?? slug };
    known.set(slug, who);
    return who;
  };
}

// -- Money

/** As many days as the screen shows. The detail of older ones is folded into months. */
const MOST_DAYS = 31;
const PACE_DAYS = 7;
const dollars = (micro: number): string | number => amountText(micro / 1_000_000, 'USD');

interface Spent {
  who: Who;
  provider: string;
  micro: number;
  estimated: boolean;
}

function readUsage(q: JsonObject, c: SourceContext): Promise<Read | null> {
  return Promise.try(() => {
    const { since } = q;
    if (since === 'year' || (typeof since === 'number' && since > MOST_DAYS))
      throw new XinuError('invalid_argument', `the days go back ${MOST_DAYS}; say a shorter \`since\``);
    return c.host.store.readTx((r) => ({ ...usageRows(r, q, c), labels: labelsOf(c.space, 'usage') }));
  });
}

function usageRows(r: Reader, q: JsonObject, c: SourceContext): Omit<Read, 'labels'> {
  const { host, space, now, call } = c;
  const device = deviceOf(r, call.threadId);
  const seen = shownTo(device);
  const here: Scope = { where: `r.space = ? AND ${seen.where}`, params: [space, ...seen.params] };
  if (q['show'] === 'limits') return limitRows(r, here, device, c);
  if (q['show'] === 'accounts') return accountRows(r, here, c);
  const named = naming(r, host);
  const spentIn = (from: number, to: number): Spent[] =>
    costBy(r, 'r.bot AS bot, u.provider AS provider', { ...here, period: { name: '', from, to } }).map(
      (x) => ({
        ...{ who: named(String(x['bot'])), provider: String(x['provider']) },
        ...{ micro: Number(x['cost']), estimated: Number(x['estimated']) === 1 },
      }),
    );
  const { days } = q;
  if (q['show'] === 'bots' || q['show'] === 'providers') {
    // Without a number of days it is this month, as on the screen.
    const { day, month } = periodsNow(r, now);
    const from = typeof days === 'number' ? (daysUpTo(r, now, days)[0] ?? day).from : month.from;
    const rows = spentIn(from, day.to);
    return q['show'] === 'bots'
      ? {
          rows: added(
            rows,
            ({ who }) => who.slug,
            ({ who }) => ({ bot: who.name }),
          ),
          ...{ fields: ['bot', 'cost', 'estimated'], as: { title: 'bot', end: 'cost' } },
        }
      : {
          rows: added(
            rows,
            (x) => x.provider,
            ({ provider }) => ({ provider }),
          ),
          ...{ fields: ['provider', 'cost', 'estimated'], as: { title: 'provider', end: 'cost' } },
        };
  }
  const count = typeof days === 'number' ? days : MOST_DAYS;
  const rows = daysUpTo(r, now, count).flatMap((day) =>
    added(
      spentIn(day.from, day.to),
      ({ who, provider }) => JSON.stringify([day.name, who.slug, provider]),
      ({ who, provider }) => ({ day: day.name, bot: who.name, provider }),
    ),
  );
  return {
    ...{ rows, fields: ['day', 'bot', 'provider', 'cost', 'estimated'] },
    as: { title: 'bot', detail: 'provider', at: 'day', end: 'cost' },
  };
}

/** One row for each key, with the sum of its money. */
const added = (
  all: readonly Spent[],
  keyOf: (s: Spent) => string,
  says: (s: Spent) => Held['values'],
): Held[] =>
  [...Map.groupBy(all, keyOf)].flatMap(([key, of]) => {
    const [first] = of;
    if (first === undefined) return [];
    const micro = of.reduce((n, s) => n + s.micro, 0);
    const values = { ...says(first), cost: dollars(micro), estimated: of.some((s) => s.estimated) };
    return [{ id: idOf(key), values }];
  });

type LimitRow = UsageReport['limits'][number];
/** What counts under a limit, and how it is called. Null: it is of no screen, or of nothing in this space. */
function limitOf(
  r: Reader,
  { limit, scope = '' }: LimitRow,
  c: SourceContext,
): { money: Scope; name: string } | null {
  const [bot = '', slug = ''] = scope.split('/');
  const nameOf = (of: string): string => naming(r, c.host)(of).name;
  switch (limit) {
    case 'day':
      return { money: ALL, name: 'Today' };
    case 'month':
      return { money: ALL, name: 'This month' };
    case 'unattended_day':
      return { money: UNATTENDED, name: 'Today, while you are away' };
    case 'unattended_month':
      return { money: UNATTENDED, name: 'This month, while you are away' };
    case 'bot_day': {
      const there = c.host.optional('roster')?.find(r, bot)?.rights.spaces.includes(c.space);
      return there === true ? { money: ofBot(bot), name: `${nameOf(bot)}, today` } : null;
    }
    case 'automation': {
      const there = automationIn(r, bot, slug, c.space);
      return there ? { money: ofAutomation(bot, slug), name: `${slug} of ${nameOf(bot)}, today` } : null;
    }
    case 'run':
    case 'mandate_day':
    case 'mandate_month':
      return null;
  }
}
const automationIn = (r: Reader, bot: string, slug: string, space: string): boolean =>
  r.prepare('SELECT 1 FROM automations WHERE bot = ? AND slug = ? AND space = ?').get([bot, slug, space]) !==
  undefined;

/**
 * The limits in force. A limit holds for all spaces together, so its balance and its pace are here only when all that
 * counts under it is of this space and may be seen in this conversation. Otherwise those fields are empty: a balance
 * would give away what is spent elsewhere, and a part of it would be wrong.
 */
function limitRows(r: Reader, here: Scope, device: string, c: SourceContext): Omit<Read, 'labels'> {
  const { host, now, zone } = c;
  const paceFrom = dayStart(now, zone, -PACE_DAYS);
  const isSeen = ({ limit }: LimitRow, money: Scope): boolean => {
    const from = limit.endsWith('month') ? Math.min(paceFrom, periodsNow(r, now).month.from) : paceFrom;
    const elsewhere: Scope = {
      ...{ ...money, where: `(${money.where}) AND NOT (${here.where})` },
      params: [...money.params, ...here.params],
      // Without an end: the money may count by a time that is ahead of the clock, after the clock was set back.
      period: { name: '', from, to: Number.MAX_SAFE_INTEGER },
    };
    return spent(r, elsewhere) === 0;
  };
  const rows = host
    .port('budget')
    .report(device)
    .limits.flatMap((l): Held[] => {
      const of = limitOf(r, l, c);
      if (of === null) return [];
      const seen = isSeen(l, of.money);
      const values = {
        ...{ limit: of.name, ceiling: dollars(l.ceilingMicro) },
        ...{ spent: seen ? dollars(l.spentMicro) : null, held: seen ? dollars(l.heldMicro) : null },
        ...{ left: seen ? dollars(l.leftMicro) : null, reached: seen ? (l.reachedOn ?? null) : null },
      };
      return [{ id: idOf(l.limit, l.scope ?? ''), values }];
    });
  return {
    ...{ rows, fields: ['limit', 'ceiling', 'spent', 'held', 'left', 'reached'] },
    as: { title: 'limit', at: 'reached', end: 'left', endNote: 'ceiling' },
  };
}

/** What the accounts of the models that this space may use have left, by the name that the owner gave each (R-148). */
function accountRows(r: Reader, here: Scope, { host, space, now }: SourceContext): Omit<Read, 'labels'> {
  const all = host.optional('accountPool')?.accounts(r, { space, seen: here }) ?? [];
  const zone = ownerZone(r);
  const wall = (at: number | undefined): string | null =>
    at === undefined
      ? null
      : Temporal.Instant.fromEpochMilliseconds(at)
          .toZonedDateTimeISO(zone)
          .toPlainDateTime()
          .toString({ smallestUnit: 'minute' });
  const rows = all.map((a): Held => ({
    id: idOf('account', a.id),
    values: {
      ...{ account: a.label, company: a.company, status: a.status, says: accountWords(a, now, zone) },
      ...{ left: a.leftPct ?? null, used: a.role === undefined ? null : a.role === 'active' },
      ...{ resets: wall(a.resetsAt ?? a.cooldownUntil), ends: wall(a.authExpiresAt) },
      ...{ requests: a.used.requests, cost: dollars(a.used.costMicro) },
    },
  }));
  return {
    rows,
    fields: ['account', 'company', 'status', 'says', 'left', 'used', 'resets', 'ends', 'requests', 'cost'],
    as: { title: 'account', detail: 'says', at: 'resets', end: 'status' },
  };
}

// -- Health

interface Part {
  title: string;
  /** Its sentence is written by code, and names no person, account, bot or conversation. */
  says?: true;
  /** What to do about it where it has no such sentence. */
  next?: string;
}
const AT_THE_MAC = 'Open Xinu Host on the Mac. It says what to do.';
const NOTICES: Part = { title: 'Notices to the phone' };
const LOOK = 'It does not work as it should. Open This Mac in the app.';
/**
 * The parts of the daemon that are the same for every space, by their whole name or the first word of it. One that is not
 * in this list is left out until somebody has looked at what it says.
 */
const PARTS: Readonly<Record<string, Part>> = {
  up: { title: 'Always on', says: true },
  disk: { title: 'Room on the Mac', says: true },
  host_memory: { title: 'Memory of the Mac', says: true },
  quota: { title: 'Room', says: true },
  job: { title: 'Regular work', says: true },
  audit: { title: 'The log of what was done', says: true },
  second_device: { title: 'A second device that can approve', says: true },
  pairing: { title: 'Adding a device', says: true },
  link: { title: 'Connection' },
  'push.key': NOTICES,
  'engine.hook': { title: 'What follows an action' },
  dates: { title: 'Dates' },
  host: { title: 'Xinu Host', next: 'Xinu Host did not answer. Open it on the Mac.' },
  volume: { title: 'Where the data lies', next: AT_THE_MAC },
  permission: { title: 'Permission', next: 'Allow it in System Settings on the Mac.' },
  posture: { title: 'The Mac', next: AT_THE_MAC },
  mac: { title: "The bot's own Mac" },
  update: { title: 'The version' },
  backup: { title: 'Backup' },
  ledger: { title: 'The record of what was deleted' },
  restore: { title: 'Restoring' },
  restore_test: { title: 'The test of the backup' },
  library_files: { title: 'Files in the backup' },
  models: { title: 'Models', next: 'It does not answer. Open Models in the app.' },
  'codex-plan': { title: 'ChatGPT plan' },
  'antigravity-plan': { title: 'Google plan' },
  browser: { title: 'Browser' },
  hooks: { title: 'Triggers from outside' },
  home: { title: 'The files of the bots' },
  memory: { title: 'Memory' },
  policy: { title: 'The rules', next: 'Some of the rules do not count. Open Rules in the app.' },
  purge: { title: 'Removing what was deleted' },
  vault: { title: 'The vault' },
  vault_reader: { title: 'Finding passwords in what is written' },
};

/** `models/anthropic#2` is of `models`, `job.sweep` of `job`. */
const groupOf = (component: string): { group: string; rest: string } => {
  const [, group = component, rest = ''] = /^([^./:]+)[./:](.*)$/.exec(component) ?? [];
  return { group, rest };
};
const wordsOf = (name: string): string => name.replaceAll(/[._-]+/g, ' ').trim();

/** How a component is named in this space; null for one that is of another space, was removed, or that nobody has listed. */
function partOf(r: Reader, component: string, space: string): Part | null {
  const { group, rest } = groupOf(component);
  if (group === 'connection') {
    const here = r.prepare('SELECT 1 FROM accounts WHERE id = ? AND space = ?').get([rest, space]);
    return here === undefined ? null : { title: 'Connection', says: true };
  }
  const whole = PARTS[component];
  if (whole !== undefined) return whole;
  const part = PARTS[group];
  if (part === undefined) return null;
  // The rest of a model names the sign-in, which may be one for another space.
  const more = group === 'models' ? (/^[^/#]*/.exec(rest)?.[0] ?? '') : rest;
  return more === '' ? part : { ...part, title: `${part.title}: ${wordsOf(more)}` };
}

const FINE: ReadonlySet<string> = new Set(['ok', 'ready', 'not_needed', 'trial', 'open']);
const STATES: Readonly<Record<string, string>> = {
  ...{ starting: 'Starting', off: 'Off', unknown: 'Not known', not_known: 'Not known' },
};

function readHealth(_: JsonObject, { host, space }: SourceContext): Promise<Read | null> {
  return Promise.try(() => {
    const own = (host.optional('healthParts')?.components() ?? []).filter((c) =>
      visibleInHealth(c.component),
    );
    const modules = host
      .health()
      .filter((m) => visibleInHealth(m.module))
      .filter((m) => m.state !== 'ready' || !own.some((c) => c.component === m.module));
    const trouble = host.optional('pushStatus')?.trouble() ?? null;
    const rows = host.store.readTx((r) => [
      ...own.flatMap(({ component, title, state, detail }): Held[] => {
        const part = partOf(r, component, space);
        if (part === null || (component === 'push.key' && trouble !== null)) return [];
        // The name of a connection is of this space, as its row is.
        const name = groupOf(component).group === 'connection' ? (title ?? part.title) : part.title;
        return [healthRow(component, name, state, part, detail)];
      }),
      // The names of the modules are those of our code. The reason of one may hold anything, so it stays in the log.
      ...modules.map((m) => {
        const title = PARTS[m.module]?.title ?? wordsOf(m.module);
        return healthRow(`module:${m.module}`, title, m.state, { title });
      }),
      ...(trouble === null ? [] : [healthRow('push.key', NOTICES.title, 'degraded', NOTICES)]),
    ]);
    // Two sign-ins of one provider have one name here, and one row.
    const each = [...new Map(rows.map((row) => [row.id, row])).values()];
    return {
      rows: each.toSorted((a, b) => Number(a.values['fine']) - Number(b.values['fine'])),
      fields: ['part', 'state', 'fine', 'next'],
      as: { title: 'part', detail: 'next', end: 'state' },
      labels: labelsOf(space, 'health'),
    };
  });
}

function healthRow(component: string, name: string, state: string, part: Part, detail?: string): Held {
  const fine = FINE.has(state);
  const known = part.says === true && detail !== undefined && detail !== '' ? detail : undefined;
  const next = fine || state === 'starting' ? null : (known ?? part.next ?? LOOK);
  const isModel = groupOf(component).group === 'models';
  return {
    id: isModel ? idOf(name) : idOf(component),
    values: { part: name, state: fine ? 'Works' : (STATES[state] ?? 'Needs a look'), fine, next },
  };
}

// -- What waits

const KINDS: Readonly<Record<string, string>> = {
  question: 'Questions',
  screen_help: 'Help at a screen',
  redact_review: 'Places to black out',
  file_handoff: 'Files to take over',
  draft: 'Drafts',
  approval: 'Approvals',
  challenge: 'Checks at a site',
  sign_in: 'Sign-ins',
  proposal: 'Proposals',
  grant_renewal: 'Permissions to renew',
  notice: 'Notices',
  mandate: 'Standing permissions',
  reminder: 'Reminders',
  files: 'Files to choose from',
  digest: 'Summaries',
  errand: 'Errands',
  automation: 'Automations',
};

function readWaiting(_: JsonObject, c: SourceContext): Promise<Read | null> {
  return Promise.try(() =>
    c.host.store.readTx((r) => {
      const named = naming(r, c.host);
      const all = waitingIn(r, c)
        .map(({ kind, bot }) => ({ kind, who: named(bot) }))
        // Nobody works on what a removed bot has asked.
        .filter(({ who }) => who !== REMOVED);
      const rows = [...Map.groupBy(all, ({ kind, who }) => JSON.stringify([kind, who.slug]))].flatMap(
        ([key, of]): Held[] => {
          const [first] = of;
          if (first === undefined) return [];
          const kind = KINDS[first.kind] ?? wordsOf(first.kind);
          return [{ id: idOf(key), values: { kind, bot: first.who.name, count: of.length } }];
        },
      );
      return {
        ...{ rows, fields: ['kind', 'bot', 'count'] },
        as: { title: 'kind', detail: 'bot', end: 'count' },
        labels: labelsOf(c.space, 'inbox'),
      };
    }),
  );
}

/** What the inbox shows of this space: its open cards, proposals that no card shows, and automations. */
function waitingIn(r: Reader, { host, space, call }: SourceContext): { kind: string; bot: string }[] {
  const seen = new Visibility(r, deviceOf(r, call.threadId));
  const cards = r
    .prepare(
      `SELECT cards.*, threads.bot AS of_bot FROM cards JOIN threads ON threads.id = cards.thread_id
       WHERE cards.state = 'open' AND threads.archived_at IS NULL AND threads.space = ?
       ORDER BY cards.rowid`,
    )
    .all([space])
    .flatMap((row) => {
      const card = cardRecord(row);
      return cardWaits(card) && seen.card(card) ? [{ kind: card.kind, bot: String(row['of_bot']) }] : [];
    });
  // One that no conversation has asked for names no space, so it is in the inbox of the app and in no view.
  const proposals = r
    .prepare(
      `SELECT threads.id AS thread, threads.bot AS bot
       FROM proposals JOIN threads ON threads.id = ${THREAD_OF_PROPOSAL}
       WHERE proposals.state = 'open' AND NOT (proposals.kind = 'rule' AND proposals.origin = 'owner')
         AND threads.space = ? AND proposals.id NOT IN (
           SELECT json_extract(body, '$.proposalId') FROM cards WHERE state = 'open' AND kind = 'proposal')
       ORDER BY proposals.id`,
    )
    .all([space])
    .filter((p) => seen.thread(String(p['thread'])))
    .map((p) => ({ kind: 'proposal', bot: String(p['bot']) }));
  const automations = (host.optional('inboxItems')?.(r, seen) ?? []).flatMap((item) => {
    const bot = textOf(item['bot']);
    return automationIn(r, bot, textOf(item['slug']), space) ? [{ kind: textOf(item['kind']), bot }] : [];
  });
  return [...cards, ...proposals, ...automations];
}

/** Kinds that wait at one step and not at the next, so that a change of one counts whatever it says now. */
const BY_STEP: readonly string[] = ['call', 'digest', 'errand', 'files'];
const objectAt = (o: JsonObject, name: string): JsonObject | null => {
  const v = o[name];
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null;
};

/** Whether an event may change how many things wait in the conversations of this space that all devices share. */
function movesWaiting(r: Reader, event: JsonObject, space: string): boolean {
  const card = objectAt(event, 'card') as unknown as CardRecord | null;
  if (card !== null)
    return (BY_STEP.includes(card.kind) || cardWaits(card)) && isSharedIn(r, card.threadId, space);
  const proposal = objectAt(event, 'proposal');
  if (proposal !== null) {
    const row = r
      .prepare(`SELECT ${THREAD_OF_PROPOSAL} AS thread FROM proposals WHERE id = ?`)
      .get([textOf(proposal['id'])]);
    return isSharedIn(r, idAt(row, 'thread'), space);
  }
  const thread = objectAt(event, 'thread');
  // Of all that changes in a conversation, only that it was put away takes something from the inbox.
  if (thread !== null)
    return thread['archivedAt'] !== undefined && isSharedIn(r, textOf(thread['id']), space);
  const row = r
    .prepare('SELECT space, thread_id, origin_thread FROM automations WHERE bot = ? AND slug = ?')
    .get([textOf(event['bot']), textOf(event['slug'])]);
  if (row?.['space'] !== space) return false;
  const seen = new Visibility(r, '');
  return [row['thread_id'], row['origin_thread']].every((id) => typeof id !== 'string' || seen.thread(id));
}
