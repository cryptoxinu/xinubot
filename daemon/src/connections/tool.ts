import type { ConnectionView, JsonObject, Labels } from '@xinu/proto';
import { inQuestion } from '../engine/in-question.ts';
import { type Reader, readRun } from '../engine/rows.ts';
import { quoted } from '../policy/card-words.ts';
import { serverToolsRule } from '../policy/registries.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { type StoredCall, readJson } from '../tools/stored.ts';
import type { LabelStore, Tool, ToolContext, ToolResult, Unsupported } from '../tools/types.ts';
import { type Match, type Nameable, nameables, plainWords, serviceCalled } from './names.ts';
import { isOfOwner, namedByOwner, offerCard } from './offers.ts';
import type { Connections, ConnectionInSpace } from './service.ts';
import { heldBack } from './take.ts';
import { type ConnectionReason, mayPass } from './types.ts';

// What a bot may do about connections: say how those of its own space are, and put the offer of one before the owner
// (rules 57 to 60). It makes, pauses, resumes and removes none (ST-10).

const TOOL = 'connections';
/** So many names are read out when several fit. */
const MOST_NAMES = 5;

const HELD: Partial<Record<ConnectionReason, Unsupported>> = {
  restore_not_proven: {
    kind: 'needs_you',
    what: 'Accounts wait until your backup is proven.',
    nearest: 'Finish the backup step first. Then connect your accounts.',
  },
  drill_overdue: {
    kind: 'needs_you',
    what: 'More accounts wait until your backup is tested.',
    nearest: 'Test your backup once, then add more accounts. Nothing on your Mac is replaced by the test.',
  },
  host_permission: {
    kind: 'needs_you',
    what: 'Xinu Host has no permission for this on the Mac.',
    nearest: 'Click Grant once in Xinu Host, at the Mac.',
  },
};
const NOT_YET = {
  by_address: {
    kind: 'not_allowed',
    what: 'A bot offers a service by its name only.',
    nearest: 'To add a server by its address, open Connections and choose "Add by address".',
  },
  not_by_owner: {
    kind: 'not_allowed',
    what: 'Only a message of yours can ask for a connection. An automation, a run without you or a task of another bot cannot.',
    nearest: 'You find every service in Connections.',
  },
  on_a_screen: {
    kind: 'needs_you',
    what: 'Words on a command line are not enough to connect a service.',
    nearest: 'Open Connections in Xinu Bot on your phone or your Mac and connect it there.',
  },
  held_back: {
    kind: 'needs_you',
    what: 'Something has to be done before this service can be connected.',
    nearest: 'Open Connections. It says what has to be done first.',
  },
  ...HELD,
} satisfies Record<string, Unsupported>;

const SERVICE = { type: 'string', minLength: 1, maxLength: 200 };
const form = (required: string[]): JsonObject => ({
  ...{ type: 'object', properties: { service: SERVICE }, required, additionalProperties: false },
});

export function connectionsTool(p: {
  connections: () => Pick<Connections, 'inSpace' | 'services'>;
  store: () => Store;
  labels: () => Pick<LabelStore, 'read'>;
  clock: Clock;
}): Tool {
  const services = (r: Reader): Nameable[] => nameables(p.connections().services(r));

  function state(r: Reader, service: string | undefined, ctx: ToolContext): ToolResult {
    const rows = p.connections().inSpace(r, ctx.space, ctx.bot);
    if (service === undefined) return answer({ connections: rows.map(told) }, ctx);
    const match = serviceCalled(service, services(r));
    if (match.is === 'no_name') return refusedAs('by_address');
    const ids = new Set(foundIn(match).map((s) => s.id));
    const those = rows.filter((c) => ids.has(c.view.service) || isCalled(c, service));
    if (those.length > 0) return answer({ connections: those.map(told) }, ctx);
    if (match.is === 'none') return answer(unknown(match.nearest), ctx);
    return answer({ connections: [], ...byAvailability(foundIn(match)) }, ctx);
  }

  function offer(t: Tx, service: string, ctx: ToolContext, source: string | null, labels: Labels) {
    const run = readRun(t, ctx.runId);
    if (!isOfOwner(run)) return refusedAs('not_by_owner');
    const all = services(t);
    const match = serviceCalled(service, all);
    if (match.is === 'no_name') return refusedAs('by_address');
    const rows = p.connections().inSpace(t, ctx.space, ctx.bot);
    const ofName = rows.filter((c) => isCalled(c, service));
    if (match.is === 'none' && ofName.length === 0) return answer(unknown(match.nearest), ctx);
    if (match.is === 'several' && ofName.length === 0) return answer(several(match.services), ctx);
    const one = match.is === 'one' ? match.service : null;
    const there = rows.filter((c) => c.view.service === one?.id || ofName.includes(c));
    const standing = standingOf(there);
    if (standing !== null) return answer(standing, ctx);
    // Whatever is left is a try that nobody finished, and the sheet goes on with it (R-576).
    if (one === null)
      return answer({ status: 'not_finished', note: 'The owner goes on in Connections.' }, ctx);
    if (!one.available) return answer(closed(one), ctx);
    const held = heldBack(ctx.space, one.id);
    if (held !== null) return refusedAs(Object.hasOwn(HELD, held) ? held : 'held_back');
    const strict = labels.untrusted || inQuestion(t, run.id);
    const named = namedByOwner(t, run, { service: one, all, strict });
    if (named === 'on_a_command_line') return refusedAs('on_a_screen');
    if (named === 'no')
      return answer(
        {
          ...{ status: 'ask_the_owner', service: one.name },
          note: 'No card was made: the owner has not named this service. Ask in the chat which one they want; they write its name themselves.',
        },
        ctx,
      );
    const made = offerCard(t, p.clock, { run, service: one, labels, source });
    return answer(
      {
        ...{ status: made === 'made' ? 'offered' : 'offer_stands', service: one.name, space: ctx.space },
        note: 'A card in this chat opens Connections. Nothing is connected until the owner does it there.',
      },
      ctx,
    );
  }

  return {
    name: TOOL,
    description:
      'Tells how the connected services and accounts (mail, calendar, chat, files) of this space are, and offers the owner to connect one that is missing.',
    localSummary: 'Is mail, calendar or another account connected; offer to connect a missing service',
    load: 'deferred',
    operations: {
      state: {
        schema: {
          ...form([]),
          description:
            'Without a service: every connection of this space. With one: that service, by its name.',
        },
        ...{ effect: 'read', labels: 'per_result' },
      },
      offer: {
        schema: {
          ...form(['service']),
          description:
            'Puts a card before the owner that opens the service in Connections. Only when the owner asked for it. The service by its name, never an address.',
        },
        ...{ effect: 'internal_write', labels: 'per_result' },
      },
    },
    notYet: NOT_YET,
    summary: (op) => (op === 'offer' ? 'Looking for the service' : 'Looking at the connections'),
    async run(op, args, ctx) {
      const { service } = args as { service?: string };
      if (op === 'state') return p.store().readTx((r) => state(r, service, ctx));
      const { labels, sources } = p.labels().read(ctx.threadId);
      const source = labels.untrusted ? await readFrom(p.store(), ctx, sources) : null;
      return ctx.commit((t) => offer(t, service ?? '', ctx, source, labels));
    },
  };
}

const answer = (value: JsonObject, ctx: ToolContext): ToolResult => ({
  ...{ content: [{ type: 'text', text: JSON.stringify(value) }], origin: 'system' },
  labels: { ...NONE, spaces: [ctx.space] },
});
/** The executor puts the words of the row in the place of the content. */
const refusedAs = (row: string): ToolResult => ({
  ...{ content: [], origin: 'system', labels: NONE, isError: true, applied: false, notYet: row },
});

const foundIn = (m: Match): Nameable[] =>
  m.is === 'one' ? [m.service] : m.is === 'several' ? m.services : [];
/** By the name that the owner sees: a server that was added by its address is in no list. */
const isCalled = (c: ConnectionInSpace, text: string): boolean => plainWords(c.name) === plainWords(text);
const namesOf = (services: readonly Nameable[]): string[] => services.slice(0, MOST_NAMES).map((s) => s.name);

/** One connection as the page shows it, without the address of the account, which comes from the service. */
function told({ name, called, view }: ConnectionInSpace): JsonObject {
  const { words, reason, lastSync, parts } = view;
  return {
    ...{ service: name, space: view.space, state: words },
    ...(called === undefined || called === name ? {} : { label: called }),
    ...(reason === undefined ? {} : { reason }),
    ...(lastSync === undefined ? {} : { lastSync: new Date(lastSync).toISOString() }),
    ...(parts === undefined
      ? {}
      : { parts: parts.map((x) => ({ name: x.name, state: x.words, ...reasonOf(x) })) }),
  };
}
const reasonOf = ({ reason }: { reason?: string }): JsonObject => (reason === undefined ? {} : { reason });

/** What a row that is there says of itself; null when none is, or only one that was never finished. */
function standingOf(rows: readonly ConnectionInSpace[]): JsonObject | null {
  const first = (words: ConnectionView['words']): ConnectionInSpace | undefined =>
    rows.find((c) => c.view.words === words);
  const works = first('working');
  if (works !== undefined) return { status: 'already_connected', ...told(works) };
  const waits = first('needs_you');
  if (waits !== undefined && mayPass((waits.view.reason ?? null) as ConnectionReason | null))
    return {
      ...{ status: 'does_not_answer', ...told(waits) },
      note: 'Xinu Bot asks it again by itself. The owner has nothing to sign in to.',
    };
  if (waits !== undefined)
    return {
      ...{ status: 'needs_sign_in', ...told(waits) },
      note: waits.asked
        ? 'A card asks the owner to sign in again. No second one was made.'
        : 'The owner signs in again in Connections. No card was made.',
    };
  const paused = first('paused');
  if (paused !== undefined)
    return {
      ...{ status: 'paused', ...told(paused) },
      note: 'The owner has paused it. Only they can let it go on, in Connections.',
    };
  const leaves = first('removing');
  return leaves === undefined
    ? null
    : { status: 'being_removed', ...told(leaves), note: 'It can be connected again when it is gone.' };
}

const unknown = (nearest: string[]): JsonObject => ({
  ...{ status: 'not_in_list', nearest },
  note: 'Xinu Bot has no service of this name. These are written most like it.',
});
const several = (services: readonly Nameable[]): JsonObject => ({
  ...{ status: 'which_one', names: namesOf(services) },
  note: 'No card was made. Ask the owner in the chat which one they mean.',
});
const closed = (s: Nameable): JsonObject => ({
  ...{ status: 'not_available', service: s.name },
  note: s.note ?? 'It cannot be connected today.',
});
const byAvailability = (services: readonly Nameable[]): JsonObject => {
  const open = services.filter((s) => s.available);
  const [first] = services;
  if (open.length > 0) return { canBeConnected: namesOf(open) };
  return first === undefined ? {} : closed(first);
};

/** What of outside is in this talk, in words that code chose (rule 60). */
async function readFrom(
  store: Store,
  ctx: ToolContext,
  sources: ReturnType<LabelStore['read']>['sources'],
): Promise<string> {
  const source = sources.find((s) => s.label === 'untrusted');
  if (source === undefined) return 'something from earlier in this chat';
  if (source.tool === 'web_search') return 'a web search';
  if (source.tool === 'web_fetch') return pageOf(store, ctx, source.stepId);
  const server = store.readTx((r) => serverToolsRule()?.wordsOf(r, source.tool) ?? null);
  return server === null ? 'something from outside' : quoted(server.label);
}
async function pageOf(store: Store, ctx: ToolContext, stepId: string): Promise<string> {
  const row = store.readTx((r) => r.prepare('SELECT result_blob FROM steps WHERE id = ?').get([stepId]));
  if (typeof row?.['result_blob'] !== 'string') return 'a web page';
  // What was read may be forgotten by now, and the card is made all the same.
  const stored = await readJson<StoredCall>(ctx.blobs, row['result_blob']).catch(() => null);
  const { urls } = (stored?.call.args ?? {}) as { urls?: unknown };
  const [first] = Array.isArray(urls) ? (urls as unknown[]) : [];
  const url = typeof first === 'string' ? URL.parse(first) : null;
  return url === null || url.hostname === '' ? 'a web page' : `a page of ${url.hostname}`;
}
