import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import { audienceOfRun } from '../../engine/automation-visibility.ts';
import { type Reader, readAction, readRun } from '../../engine/rows.ts';
import { sessionKeyOf } from '../../policy/session-key.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { isHeard, isVersionHeard } from '../../systems/audience.ts';
import { StepFailed } from '../../systems/failed.ts';
import { healthOf, viewOf } from '../../systems/health.ts';
import { labelsOf } from '../../systems/job.ts';
import { keptOf } from '../../systems/kept.ts';
import { type Draft, PACKAGES, SYSTEM } from '../../systems/manifest.ts';
import { type Signed, signedFor } from '../../systems/reach.ts';
import {
  type Right,
  type Stored,
  type SystemId,
  type Version,
  findSystem,
  findVersion,
  labelsOfRuns,
  newestVersion,
  runsWhere,
  systemsWhere,
} from '../../systems/rows.ts';
import { keepSigned } from '../../systems/signed.ts';
import { changeWords, planWords, sheetWords } from '../../systems/words.ts';
import { bytes, facts as said, wordsOnly } from '../files/parts.ts';
import type { ActionFacts, Operation, Tool, ToolContext, ToolResult } from '../types.ts';
import { closeOffers, lastTried, tellDid } from './notices.ts';
import { type TryArgs, type TryParts, failedTry, proveSigned, tryDraft } from './try.ts';

export const SYSTEM_TOOL = 'system';
export const GUIDE = readFileSync(join(import.meta.dirname, 'system-guide.md'), 'utf8');
const TRY_MS = 600_000;
const MOST_CHARS = 60_000;
const RUNS_SHOWN = 20;

export interface SystemToolParts extends TryParts {
  /** Starts a step now, once for this key, and says how the scheduler took it. */
  start: (t: Tx, id: SystemId, step: string, key: string) => string;
}
interface Named {
  slug: string;
  digest?: string;
}
const only = (properties: JsonObject, ...required: string[]): JsonObject => ({
  ...{ type: 'object', additionalProperties: false, properties, required },
});
const text = (maxLength: number, description?: string): JsonObject => ({
  ...{ type: 'string', minLength: 1, maxLength },
  ...(description === undefined ? {} : { description }),
});
const SLUG = text(39, 'Its short name');
const DIGEST = text(64, 'A version by its digest. Without it: the draft that this chat has tried last');
/** The form of the manifest is checked again in full, and there it says what is not built yet. */
const DRAFT: JsonObject = {
  ...{ type: 'object', properties: SYSTEM['properties'] as Json },
  description: 'system.json, as the guide describes it',
};
const OWN = { readsPrivate: false, returnsUntrusted: false };

/** With what a bot builds a system: code with tests that the clock starts, on paper alone (L41a). */
export function systemTool(p: SystemToolParts): Tool {
  const { systems } = p;
  const parts = systems.p;
  const read = <T>(fn: (r: Reader) => T): T => parts.store().readTx(fn);
  const NOT_HERE = 'you have no such system in this space';
  const isOwn = (r: Reader, s: Stored, ctx: ToolContext): boolean =>
    s.space === ctx.space && isHeard(r, audienceOfRun(r, ctx.runId), s);
  /** One of this bot in the space of this run. Of another space, or of a private talk, nobody is told that it is there. */
  function own(r: Reader, slug: string, ctx: ToolContext): Stored {
    const s = findSystem(r, { bot: ctx.bot, slug });
    if (s === null || !isOwn(r, s, ctx)) throw new XinuError('not_found', NOT_HERE);
    return s;
  }
  /** A version that whoever reads along here may see: a private talk can have tried one under the same name. */
  function heard(r: Reader, v: Version | null, ctx: ToolContext): Version | null {
    if (v?.space !== ctx.space) return null;
    return isVersionHeard(r, audienceOfRun(r, ctx.runId), v) ? v : null;
  }
  const nameOf = (r: Reader, s: Stored): string => findVersion(r, s, s.digest)?.draft.system.name ?? s.slug;

  interface Asked {
    v: Version;
    /** Null: the owner signs it. */
    right: Right | null;
  }
  function asked(r: Reader, { slug, digest }: Named, ctx: ToolContext): Asked {
    const id = { bot: ctx.bot, slug };
    const wanted = digest ?? lastTried(r, id, ctx.threadId);
    const v = heard(r, wanted === null ? newestVersion(r, id) : findVersion(r, id, wanted), ctx);
    if (v === null) throw new XinuError('not_found', 'there is no such draft: call try first');
    systems.requireName(r, id, ctx.space, audienceOfRun(r, ctx.runId));
    const s = findSystem(r, id);
    // What was stopped is let go on by the owner alone.
    return { v, right: s === null || s.state === 'on' ? systems.rightOf(r, v) : null };
  }

  function toSign(args: Named, ctx: ToolContext): ActionFacts {
    return read((r) => {
      const { v } = asked(r, args, ctx);
      const { inputs } = v.draft.system;
      return {
        ...{ subject: { kind: 'job', bot: ctx.bot, name: v.slug }, account: null, machine: 'host' },
        ...{
          target: { slug: v.slug, digest: v.digest, inputs },
          payload: bytes(sheetWords(r, v)),
        },
        risks: ['automation_change'],
      };
    });
  }
  /** By the owner's signature, or their order in their open app. A grant for something else puts no system in force. */
  function signedBy(t: Tx, key: string, draft: Draft): Signed {
    const a = readAction(t, key);
    const opened = sessionKeyOf(t, a);
    if (opened !== null) return signedFor(draft, opened);
    const [by, id = ''] = (a.authorisedBy ?? '').split(':', 2);
    if (by !== 'approval') throw new EffectNotApplied('only the owner puts this in force');
    const keyId = t.prepare('SELECT key_id FROM approvals WHERE id = ?').get([id])?.['key_id'];
    return signedFor(draft, typeof keyId === 'string' ? keyId : undefined);
  }
  /**
   * The code of others is brought and run once the owner has signed for it. When its tests do not hold, nothing begins,
   * and what the owner has signed stands for the repair.
   */
  async function requireProven(v: Version, ctx: ToolContext, key?: string): Promise<ToolResult | null> {
    if (v.draft.files[PACKAGES] === undefined) return null;
    try {
      await proveSigned(p, v, ctx);
      return null;
    } catch (e) {
      const isTheirs = e instanceof XinuError && e.code === 'invalid_argument';
      if (ctx.signal.aborted || !(e instanceof StepFailed || isTheirs)) throw e;
      if (key !== undefined)
        parts.store().tx((t) => keepSigned(t, parts.clock, v, signedBy(t, key, v.draft)));
      const why = e instanceof StepFailed ? e : new StepFailed(e.message, 'tests');
      const failed = failedTry(p, why, ctx);
      const next =
        'The owner has signed, and is not asked again for the same reach. Repair it, call try, and then propose.';
      return { ...failed, content: [...failed.content, ...said({ next })] };
    }
  }
  async function proposeSigned(ctx: ToolContext): Promise<ToolResult> {
    const { key, approved } = ctx;
    const { slug, digest } = approved?.target ?? {};
    if (key === undefined || typeof slug !== 'string' || typeof digest !== 'string')
      throw new EffectNotApplied();
    const wanted = read((r) => heard(r, findVersion(r, { bot: ctx.bot, slug }, digest), ctx));
    if (wanted === null) throw new EffectNotApplied('this draft is not there any more');
    const failed = await requireProven(wanted, ctx, key);
    if (failed !== null) return failed;
    const done = parts.store().tx((t): JsonObject => {
      const v = heard(t, findVersion(t, { bot: ctx.bot, slug }, digest), ctx);
      if (v === null) throw new EffectNotApplied('this draft is not there any more');
      systems.requireName(t, v, ctx.space, audienceOfRun(t, ctx.runId));
      const right = signedBy(t, key, v.draft);
      const s = systems.install(t, v, right, { by: 'bot', runId: ctx.runId }, { isOn: true });
      closeOffers(t, v);
      return shown(t, s, v);
    });
    const receipt = { level: 'read_back' as const, ref: { slug }, at: parts.clock.now() };
    return { origin: 'system', content: said(done), receipt };
  }
  async function propose(args: Named, ctx: ToolContext): Promise<ToolResult> {
    const { v: wanted, right: known } = read((r) => asked(r, args, ctx));
    const failed = known === null ? null : await requireProven(wanted, ctx);
    if (failed !== null) return failed;
    return ctx.commit((t) => {
      const { v, right } = asked(t, args, ctx);
      if (right === null)
        throw new XinuError('conflict', 'this asks the owner now: make the same call again');
      const was = findSystem(t, v);
      const before = was === null ? null : findVersion(t, was, was.digest);
      const changes = before === null ? [] : changeWords(t, before.draft, v.draft);
      const s = systems.install(t, v, right, { by: 'bot', runId: ctx.runId });
      closeOffers(t, v);
      const labels = unionLabels(v.labels, p.labels().read(ctx.threadId).labels);
      // Nobody signs for larger limits, another time or a louder notice, so each such change is told by its name.
      if (was?.digest !== v.digest && (labels.untrusted || changes.length > 0))
        tellDid(t, parts.clock, {
          ...{ id: v, ctx, labels, did: 'installed', digest: v.digest, name: v.draft.system.name },
          more:
            changes.length === 0
              ? planWords(t, v.draft.system)
              : `${planWords(t, v.draft.system)} What has changed: ${changes.join('. ')}.`,
        });
      return { origin: 'system', content: said(shown(t, s, v)) };
    });
  }
  const shown = (r: Reader, s: Stored, v: Version): JsonObject => ({
    ...{ status: s.state, slug: s.slug, version: s.version, digest: s.digest },
    steps: planWords(r, v.draft.system),
  });

  /** What only takes something back. The owner is told of it when an outside text may have been behind it. */
  function change(op: 'pause' | 'rollback' | 'remove', slug: string, ctx: ToolContext): ToolResult {
    return ctx.commit((t) => {
      const s = own(t, slug, ctx);
      const by = { by: 'bot', runId: ctx.runId } as const;
      const name = nameOf(t, s);
      const labels = unionLabels(s.labels, p.labels().read(ctx.threadId).labels);
      const next =
        op === 'pause'
          ? s.state === 'on'
            ? systems.halt(t, s, 'paused')
            : s
          : op === 'rollback'
            ? systems.rollBack(t, s, by)
            : systems.remove(t, s, by);
      const isChanged = next.state !== s.state || next.digest !== s.digest;
      if (isChanged && (op === 'remove' || labels.untrusted))
        tellDid(t, parts.clock, {
          ...{ id: s, ctx, labels, name, digest: next.digest },
          did: op === 'pause' ? 'paused' : op === 'rollback' ? 'rolled_back' : 'removed',
        });
      return { origin: 'system', content: said({ status: next.state, slug, version: next.version }) };
    });
  }
  function runStepNow({ slug, step }: { slug: string; step: string }, ctx: ToolContext): ToolResult {
    return ctx.commit((t) => {
      const fired = p.start(t, own(t, slug, ctx), step, `n:${ctx.stepId}`);
      return {
        origin: 'system',
        content: said({
          status: fired === 'folded' ? 'it waits for the one at work' : 'started',
          slug,
          step,
        }),
      };
    });
  }

  // -- What is read. A page of somebody else may stand in all of it.

  const outside = (labels: Labels, value: Json, more?: string): ToolResult => ({
    ...{ origin: 'untrusted', labels: { ...labels, untrusted: true }, content: said(value, more) },
  });
  /** Of the system, and of whatever of its runs is shown: a run can hold what its version alone says nothing of. */
  const labelsFor = (r: Reader, s: Stored, shown: readonly Labels[]): Labels => {
    const v = findVersion(r, s, s.digest);
    return [...(v === null ? [] : [labelsOf(v)]), ...shown].reduce(unionLabels, s.labels);
  };
  function status(slug: string, ctx: ToolContext): ToolResult {
    return read((r) => {
      const s = own(r, slug, ctx);
      const view = viewOf(parts, r, s, (pages) => p.views.places(r, s, pages));
      if (view === null) throw new XinuError('not_found', 'its version is not there any more');
      // Its last results come from its runs, and the book from what they have kept.
      const behind = [...labelsOfRuns(r, s), keptOf(r, s).labels];
      return outside(labelsFor(r, s, behind), view as unknown as Json);
    });
  }
  /** What was kept, from which "what was it last Tuesday" is answered. */
  function logs(
    { slug, step, day }: { slug: string; step?: string; day?: string },
    ctx: ToolContext,
  ): ToolResult {
    return read((r) => {
      const s = own(r, slug, ctx);
      const zone = ownerZone(r);
      const where = `bot = ? AND slug = ?${step === undefined ? '' : ' AND step = ?'}`;
      const all = runsWhere(
        r,
        where,
        [s.bot, s.slug, ...(step === undefined ? [] : [step])],
        day === undefined ? RUNS_SHOWN : 2000,
      );
      const wanted = all
        .filter((x) => day === undefined || dayOf(x.dueAt, zone).name === day)
        .slice(0, RUNS_SHOWN);
      const shown = wanted.map((x) => x.labels);
      return outside(labelsFor(r, s, shown), {
        zone,
        runs: wanted.map((x) => ({
          ...{ step: x.step, day: dayOf(x.dueAt, zone).name, result: x.result },
          ...(x.reason === undefined ? {} : { reason: x.reason }),
          ...(x.asOf === undefined ? {} : { asOf: x.asOf }),
          ...(x.because === undefined ? {} : { because: x.because as unknown as Json }),
          // Of the newest, or of the day that was asked for.
          ...(x.rows === undefined || (day === undefined && x !== wanted[0])
            ? {}
            : { rows: x.rows as unknown as Json }),
          ...(x.log === undefined ? {} : { printed: x.log }),
        })),
      });
    });
  }
  function checkout({ slug, digest }: Named, ctx: ToolContext): ToolResult {
    return read((r) => {
      const id = { bot: ctx.bot, slug };
      const s = findSystem(r, id);
      // One that is not for whoever reads along here is not told of by its drafts either.
      const isStrange = s !== null && !isOwn(r, s, ctx);
      const wanted = digest ?? s?.digest;
      const found = wanted === undefined ? newestVersion(r, id) : findVersion(r, id, wanted);
      const v = isStrange ? null : heard(r, found, ctx);
      if (v === null) throw new XinuError('not_found', NOT_HERE);
      const { system, files } = v.draft;
      return outside(labelsOf(v), {
        digest: v.digest,
        manifest: system as unknown as Json,
        files: { ...files },
      });
    });
  }
  const list = (ctx: ToolContext): JsonObject =>
    read((r) => ({
      systems: systemsWhere(r, 'bot = ? AND space = ?', [ctx.bot, ctx.space]).flatMap((s) => {
        if (!isOwn(r, s, ctx)) return [];
        const { health, words } = healthOf(parts, r, s);
        return {
          slug: s.slug,
          state: s.state,
          health,
          ...(words === undefined ? {} : { why: words }),
          version: s.version,
        };
      }),
    }));

  const op = (schema: JsonObject, effect: Operation['effect'], more: Partial<Operation> = {}): Operation => ({
    // Every version stays, and what is stopped can start again.
    ...{ schema, effect, deletes: false, labels: OWN, ...more },
  });
  const outsideText: Partial<Operation> = { labels: 'per_result', maxChars: MOST_CHARS };
  return {
    name: SYSTEM_TOOL,
    load: 'deferred',
    description:
      'Builds something that works by itself from code: a data pull each morning, a watch over figures, a stock picker on paper. Its steps are code: they can read pages and data services, trackers and folders of the owner, start by the clock, a message or a file, and wake you only when there is something to judge. Read guide first, then try, then propose. For a plain reminder or a single check use schedule.',
    operations: {
      list: op(only({}), 'read'),
      status: op(only({ slug: SLUG }, 'slug'), 'read', outsideText),
      logs: op(
        only({ slug: SLUG, step: text(20), day: text(10, 'A date of the owner, 2027-01-19') }, 'slug'),
        ...(['read', outsideText] as const),
      ),
      checkout: op(only({ slug: SLUG, digest: text(64) }, 'slug'), 'read', {
        labels: 'per_result',
        maxChars: 300_000,
      }),
      guide: op(only({}), 'read'),
      try: op(
        only(
          {
            manifest: DRAFT,
            files: {
              ...{ type: 'object', additionalProperties: { type: 'string' } },
              description: 'Every file by its path: src/pull.mjs, tests/pull.test.mjs',
            },
            step: text(20, 'Only this step runs, and nothing is kept'),
            state: { description: 'With step: what it saved last' },
            form: only(
              {
                values: { type: 'object', description: 'What stands in the controls, by their ids' },
                row: text(60),
              },
              'values',
            ),
            says: text(
              300,
              'One sentence to the owner above the button Keep. Its figures stand in the result',
            ),
          },
          ...['manifest', 'files'],
        ),
        'internal_write',
        { ...outsideText, timeoutMs: TRY_MS },
      ),
      run_step: op(only({ slug: SLUG, step: text(20) }, 'slug', 'step'), 'internal_write'),
      pause: op(only({ slug: SLUG }, 'slug'), 'internal_write'),
      rollback: op(only({ slug: SLUG }, 'slug'), 'internal_write'),
      remove: op(only({ slug: SLUG }, 'slug'), 'internal_write', { deletes: true }),
      propose: op(
        only({ slug: SLUG, digest: DIGEST }, 'slug'),
        (args, ctx) =>
          read((r) => (asked(r, args as Named, ctx).right === null ? 'external_effect' : 'internal_write')),
        { timeoutMs: TRY_MS },
      ),
    },
    facts(name, args, ctx) {
      return Promise.try(() =>
        name === 'propose' && read((r) => asked(r, args as Named, ctx).right === null)
          ? toSign(args as Named, ctx)
          : wordsOnly(args),
      );
    },
    run(name, args, ctx) {
      return Promise.try((): ToolResult | Promise<ToolResult> => {
        const { slug } = args as Named;
        switch (name) {
          case 'list':
            return { origin: 'system', content: said(list(ctx)) };
          case 'guide':
            return { origin: 'system', content: said({ guide: 'how a system is built' }, GUIDE) };
          case 'status':
            return status(slug, ctx);
          case 'logs':
            return logs(args as { slug: string }, ctx);
          case 'checkout':
            return checkout(args as Named, ctx);
          case 'try':
            return tryDraft(p, args as TryArgs, ctx);
          case 'run_step':
            return runStepNow(args as { slug: string; step: string }, ctx);
          case 'pause':
          case 'rollback':
          case 'remove':
            return change(name, slug, ctx);
          case 'propose':
            return ctx.key === undefined ? propose(args as Named, ctx) : proposeSigned(ctx);
          default:
            throw new XinuError('invalid_argument', 'there is no such operation');
        }
      });
    },
    about: 'the systems that your bots have built',
    lookup: (_, action) =>
      Promise.try(() =>
        read((r) => {
          const { slug, digest } = action.target;
          const s =
            typeof slug === 'string' ? findSystem(r, { bot: readRun(r, action.runId).bot, slug }) : null;
          const isDone = s?.digest === digest && s?.state === 'on' && s?.authority.by === 'signed';
          return isDone ? 'applied' : 'not_applied';
        }),
      ),
    looksUp: ['propose'],
    summary: (name) => SUMMARY[name] ?? 'Looking at what it has built',
  };
}
const SUMMARY: Partial<Record<string, string>> = {
  ...{ try: 'Trying out a system', propose: 'Putting a system to work', run_step: 'Starting a step' },
  ...{ pause: 'Pausing a system', rollback: 'Going back to the version before', remove: 'Removing a system' },
};
