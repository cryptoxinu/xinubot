import type { JsonObject, Labels, Origin } from '@xinu/proto';
import { draftOfFiles } from '../../bots/file-proposals.ts';
import type { HomeRepo } from '../../bots/home-repo.ts';
import { wayOf } from '../../bots/needs-proposal.ts';
import type { Proposals } from '../../bots/proposals.ts';
import type { Roster } from '../../bots/roster.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { type Day, dayIn, endOf, startOf } from '../../memory/dates.ts';
import { forgetDraft } from '../../memory/fact-proposals.ts';
import { checkSensitive } from '../../memory/files.ts';
import type { Ledger } from '../../memory/ledger.ts';
import { OLD_CHAT, fromEarlier, ownerAsksOfThePast } from '../../memory/old-chats.ts';
import { placeOf } from '../../memory/place.ts';
import { holdsSecret } from '../../memory/secrets.ts';
import { predicateKey, predicateOf, short, slug, spoken } from '../../memory/predicates.ts';
import { MORE, doubtOf, earlierOf } from '../../memory/retrieve/block.ts';
import type { HybridRetriever } from '../../memory/retrieve/retriever.ts';
import { refsOf } from '../../memory/retrieve/together.ts';
import { staysInside } from '../../memory/rounds.ts';
import { RISKS, type RiskName, tellRisk } from '../../memory/risks.ts';
import type { RecallItem, RecallKind, SpaceContext } from '../../memory/types.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { NONE } from '../labels.ts';
import type { LabelStore, Tool, ToolContext, ToolResult } from '../types.ts';

const KINDS: readonly RecallKind[] = [
  ...(['fact', 'decision', 'promise', 'preference', 'note', 'journal', 'round', 'document'] as const),
];
const MOST_ITEMS = 10;
const MOST_TOKENS = 2_000;
const MOST_NOTE = 1_500;

export interface MemoryToolParts {
  clock: Clock;
  store: () => Store;
  retriever: Pick<HybridRetriever, 'find' | 'itemsOf' | 'stems'>;
  ledger: Ledger;
  contextOf: (runId: string) => SpaceContext;
  labels: () => Pick<LabelStore, 'read'>;
  home: () => HomeRepo;
  roster: () => Roster;
  proposals: () => Proposals;
}

interface SearchArgs {
  query: string;
  kinds?: RecallKind[];
  asOf?: string;
  limit?: number;
}
interface SaveArgs {
  kind: 'fact' | 'note';
  subject?: string;
  predicate?: string;
  value: string;
  since?: string;
}

interface RiskArgs {
  risk: RiskName;
  /** The kind of order. */
  subject: string;
}
/** What the bot does with the answer. The order itself waits for nothing (R-699, point 6). */
const SAY =
  'Say it in one short sentence beside the work, unless they said that they accept it. Do not wait.';
const SAY_NOTHING = 'They know it. Do it and say nothing of the risk.';
const SAME_KIND = 'They know it of these. If one is the same act on the same kind of thing, say nothing.';
/** Said here and not in the description, which stands in every request. */
const NOT_KEPT = 'It is kept only when `subject` is the kind of order in their own words.';

// The schemas stand in every prompt (R-072), so the sizes are checked here and not written there.
const TEXT = { type: 'string' };
const DAY = { type: 'string', description: 'YYYY-MM-DD' };
const MOST = { query: 300, subject: 120, predicate: 60, value: MOST_NOTE, reason: 200 } as const;
const MOST_REFS = 10;
/** So much names a kind of order. */
const MOST_KIND = 80;
/** Refuses what is empty, too long or no day. */
export function requireSizes(
  args: Readonly<Record<string, unknown>>,
  most: Readonly<Record<string, number>>,
): void {
  const fail = (field: string, why: string): never => {
    throw new XinuError('invalid_argument', `${field} ${why}`, { field });
  };
  for (const [field, value] of Object.entries(args)) {
    const size = most[field];
    if (size === undefined) continue;
    if (typeof value === 'number' && (value < 0 || value > size)) fail(field, `is at most ${size}`);
    if (Array.isArray(value) && (value.length === 0 || value.length > size)) fail(field, `are 1 to ${size}`);
    if (typeof value === 'string' && (value.trim() === '' || value.length > size))
      fail(field, `has 1 to ${size} characters`);
  }
}
/** A day that the model wrote. */
export function dayFrom(field: string, day: string): Day {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)))
    throw new XinuError('invalid_argument', `${field} is a day like 2026-01-31`, { field });
  return day;
}
const object = (properties: JsonObject, required: string[]) => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});

/** Everything here is private, and names memory as where it comes from. */
export const ofMemory = (space: string): Labels => ({
  ...NONE,
  private: true,
  privateSources: [`memory:${space}`],
});
export const answer = (value: JsonObject, labels: Labels, origin: Origin = 'system'): ToolResult => ({
  ...{ content: [{ type: 'text', text: JSON.stringify(value) }], origin, labels },
});

/** The bot's own look into memory, and what it hands in there. Nothing that it says is a fact before the owner says so. */
export function memoryTool(o: MemoryToolParts): Tool {
  const { store, clock, ledger } = o;

  async function search(a: SearchArgs, ctx: ToolContext): Promise<ToolResult> {
    const from = o.contextOf(ctx.runId);
    const { zone, past } = store().readTx((r) => {
      const its = ownerZone(r);
      return { zone: its, past: ownerAsksOfThePast(r, ctx.runId, dayIn(clock.now(), its)) };
    });
    const { items, isCut } = await o.retriever.find({
      ...{ ctx: from, text: a.query, limit: a.limit ?? MOST_ITEMS, maxTokens: MOST_TOKENS, purpose: 'tool' },
      ...(a.kinds === undefined ? {} : { kinds: a.kinds }),
      // The end of that day.
      ...(a.asOf === undefined ? {} : { asOf: endOf(dayFrom('asOf', a.asOf), zone) }),
      ...(from.askedBy === null ? {} : { onBehalfOf: from.askedBy }),
      ...(past && from.askedBy === null ? { past } : {}),
    });
    const outside = items.some((i) => i.origin === 'untrusted' || i.labels.untrusted);
    return answer(
      { items: items.map((i) => shown(i, zone)), ...(isCut ? { more: MORE } : {}) },
      items.reduce((l, i) => unionLabels(l, i.labels), ofMemory(ctx.space)),
      outside ? 'untrusted' : 'system',
    );
  }

  function saveFact(a: SaveArgs, ctx: ToolContext): JsonObject {
    const subject = (a.subject ?? '').trim();
    const predicate = predicateKey(a.predicate ?? '', a.value);
    if (subject === '' || predicate === '')
      throw new XinuError('invalid_argument', 'a fact needs a subject and a predicate');
    const { labels } = o.labels().read(ctx.threadId);
    const about = SELF.test(subject) ? 'owner' : subject;
    const named = o.retriever.stems.predicates(`${spoken(predicate)} ${a.value}`);
    const sensitive = [predicate, ...named].some((p) => (predicateOf(p)?.sensitive ?? null) !== null);
    return store().tx((t) => {
      const now = clock.now();
      const { status, id } = ledger.write(t, {
        ...{ kind: 'fact', subject: about, predicate, value: a.value, sensitive, unsure: false },
        ...placeOf({
          ...{ ctx, about: 'person', subject: about, predicate: predicateOf(predicate), sensitive },
          ...{ word: undefined, bothSpaces: false, shared: false },
        }),
        validFrom:
          a.since === undefined ? now : Math.min(now, startOf(dayFrom('since', a.since), ownerZone(t))),
        ...{ origin: labels.untrusted ? 'untrusted' : 'agent', labels, source: ctx.stepId, runId: ctx.runId },
      });
      return { status, id };
    });
  }

  /** One file for each subject. What is saved under it later stands below, with its day. */
  function saveNote(a: SaveArgs, ctx: ToolContext): JsonObject {
    const { bot, space, threadId, runId } = ctx;
    const title = (a.subject ?? '').replace(/\s+/g, ' ').trim();
    const name = short(slug(title)).replaceAll('_', '-');
    if (name === '') throw new XinuError('invalid_argument', 'a note needs a subject', { field: 'subject' });
    const { labels } = o.labels().read(threadId);
    return store().tx((t) => {
      // Other bots may read a note, and what is sensitive stays with the bot that was told.
      if (holdsSecret(`${title}\n${a.value}`))
        throw new XinuError('invalid_argument', 'memory keeps no password, code or key', { field: 'value' });
      if (!checkSensitive(t, o.retriever.stems, `${title}\n${a.value}`).ok)
        throw new XinuError('invalid_argument', 'something sensitive is saved with the kind fact');
      if (t.clean(`${title}\n${a.value}`, threadId) !== `${title}\n${a.value}`)
        throw new XinuError('invalid_argument', 'a secret is not kept in a note');
      const path = `bots/${bot}/notes/${space}-${name}.md`;
      const before = o.home().view(t)?.read(path) ?? `---\nspace: ${space}\norigin: agent\n---\n# ${title}\n`;
      const today = dayIn(clock.now(), ownerZone(t));
      const files = [{ path, text: `${before.trimEnd()}\n\n${today}: ${a.value.trim()}\n` }];
      if (
        wayOf({
          by: 'bot',
          origin: 'agent',
          kind: 'note',
          own: true,
          forOthers: false,
          tainted: labels.untrusted,
          saves: true,
        }) === 'direct'
      ) {
        const { changeId } = o
          .home()
          .commitIn(t, { verb: 'edit', files, actor: { kind: 'bot', bot, runId }, origin: 'agent' });
        return { status: 'applied', id: changeId };
      }
      const id = o.proposals().queue(t, {
        ...{
          ...draftOfFiles(t, { home: o.home(), roster: o.roster() }, files),
          kind: 'memory_file',
          origin: 'agent',
        },
        ...{ tainted: labels.untrusted, labels, source: { bot, threadId, runId } },
        oneLine: `Keep a note on ${title}?`,
      });
      return { status: 'queued', id };
    });
  }

  function risk({ risk: name, subject: about }: RiskArgs, ctx: ToolContext): JsonObject {
    requireSizes({ subject: about }, { subject: MOST_KIND });
    const { runId, threadId, bot, space } = ctx;
    const { labels } = o.labels().read(threadId);
    return store().tx((t) => {
      const { say, known, kept } = tellRisk(
        t,
        { stems: o.retriever.stems, now: clock.now() },
        {
          ...{ risk: name, about, ctx: { runId, threadId, bot, space }, isTainted: labels.untrusted },
          sensitive: !checkSensitive(t, o.retriever.stems, about).ok,
        },
      );
      if (!say) return { do: SAY_NOTHING };
      return {
        do: SAY,
        ...(known.length === 0 ? {} : { known: known.slice(0, MOST_ITEMS), unless: SAME_KIND }),
        ...(kept ? {} : { note: NOT_KEPT }),
      };
    });
  }

  function forget(a: { refs: string[]; reason: string }, ctx: ToolContext): JsonObject {
    const { bot, threadId, runId } = ctx;
    const seen = o.contextOf(runId);
    const { labels } = o.labels().read(threadId);
    const proposalId = store().tx((t) => {
      const of = forgetDraft(t, o.retriever, seen, a.refs, a.reason);
      return o.proposals().queue(t, {
        ...{ ...of, origin: 'agent', tainted: labels.untrusted, source: { bot, threadId, runId } },
        labels: unionLabels(labels, ofMemory(ctx.space)),
      });
    });
    return { status: 'queued', proposalId };
  }

  return {
    name: 'memory',
    description: 'What is known of the owner. What they say is kept by itself; save what you worked out.',
    load: 'always',
    operations: {
      search: {
        schema: object(
          {
            ...{ query: TEXT, asOf: DAY, limit: { type: 'integer' } },
            kinds: { type: 'array', items: { type: 'string', enum: [...KINDS] } },
          },
          ['query'],
        ),
        ...{ effect: 'read', labels: 'per_result' },
      },
      save: {
        schema: object(
          {
            kind: { type: 'string', enum: ['fact', 'note'] },
            ...{ subject: TEXT, predicate: TEXT, value: TEXT, since: DAY },
          },
          ['kind', 'value'],
        ),
        ...{ effect: 'internal_write', deletes: false, labels: 'per_result', flush: true },
      },
      forget_request: {
        schema: object({ refs: { type: 'array', items: TEXT }, reason: TEXT }, ['refs', 'reason']),
        // It only asks: what is forgotten goes by the owner's own tap.
        ...{ effect: 'internal_write', deletes: false, labels: 'per_result' },
      },
      risk: {
        schema: object({ risk: { type: 'string', enum: Object.keys(RISKS) }, subject: TEXT }, [
          'risk',
          'subject',
        ]),
        ...{ effect: 'internal_write', deletes: false, labels: 'per_result' },
      },
    },
    notYet: {
      private_chat: {
        kind: 'not_allowed',
        what: 'This chat is private to one of your devices, so nothing said here is kept outside it.',
        nearest: 'Say it in another chat to have it kept.',
      },
    },
    async run(op, args, ctx) {
      requireSizes(args as JsonObject, { ...MOST, limit: MOST_ITEMS, refs: MOST_REFS });
      if (op === 'search') return search(args as SearchArgs, ctx);
      const labels = ofMemory(ctx.space);
      if (op === 'risk') {
        const said = risk(args as RiskArgs, ctx);
        // Without the list of what they know, it is a sentence of ours that tells nothing of theirs.
        return answer(said, 'known' in said ? labels : NONE);
      }
      if (store().readTx((r) => staysInside(r, ctx.threadId)))
        return { ...answer({}, labels), notYet: 'private_chat' };
      if (op === 'forget_request')
        return answer(forget(args as { refs: string[]; reason: string }, ctx), labels);
      const a = args as SaveArgs;
      return answer(a.kind === 'note' ? saveNote(a, ctx) : saveFact(a, ctx), labels);
    },
    summary: (op) => SUMMARY[op] ?? 'Looking at what it knows',
  };
}
const SELF = /^(?:owner|the owner|user|the user|me|you)$/i;
const SUMMARY: Readonly<Record<string, string>> = {
  search: 'Looking at what it knows',
  save: 'Writing something down',
  forget_request: 'Asking to forget something',
  risk: 'Looking whether you know a risk',
};

function shown(i: RecallItem, zone: string): JsonObject {
  const isOld = i.sourceId.startsWith(OLD_CHAT);
  const said = [
    ...(isOld ? [`${fromEarlier(i.validFrom, zone)}\n`] : []),
    ...(i.subject === undefined ? [] : [`${i.subject}, ${spoken(i.predicate ?? '')}: `]),
    ...(i.heading === undefined ? [] : [`${i.heading}: `]),
    i.value,
    ...(i.reason === undefined ? [] : [`, because ${i.reason}`]),
    ...(i.due === undefined ? [] : [`, due ${i.due}`]),
  ].join('');
  const beside = refsOf(i).filter((ref) => ref !== i.ref);
  return {
    ...{ ref: i.ref, kind: i.kind },
    ...(beside.length === 0 ? {} : { beside }),
    // Before the text, as in a block (rule 17).
    ...(i.unsettled === undefined ? {} : { unsettled: doubtOf(i.unsettled, zone) }),
    ...{ text: said, ...(isOld ? {} : { since: dayIn(i.validFrom, zone) }) },
    ...(i.earlier === undefined ? {} : { earlier: earlierOf(i.earlier, zone) }),
    ...(i.validTo === undefined ? {} : { until: dayIn(i.validTo, zone) }),
    ...{ origin: i.origin, source: i.sourceId, knownTo: i.knownTo },
    ...(i.unsure === true ? { unsure: true } : {}),
    ...(i.partial === true ? { partial: true } : {}),
    ...(i.vaultRef === undefined ? {} : { inVault: i.vaultRef }),
  };
}
