import type { BotRecipe, JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { readBot, writeBot } from '../../bots/bot-file.ts';
import {
  type DraftParts,
  MAX_SHOWN_BYTES,
  checkedDraft,
  draftOf,
  interviewOf,
  withTalk,
} from '../../bots/designer/draft.ts';
import { MOST_OLD, type OldText, carried, oldTextsIn, piecesOf } from '../../bots/designer/old-texts.ts';
import { openTo, workOf } from '../../memory/pass/own-messages.ts';
import { HIDDEN } from '../../memory/tombstones.ts';
import type { Edits } from '../../bots/edits.ts';
import { draftOfFiles } from '../../bots/file-proposals.ts';
import { spacesOfFiles, spacesOfName } from '../../bots/file-spaces.ts';
import { frontOf } from '../../bots/front-matter.ts';
import { originsOf } from '../../bots/home-log.ts';
import { type HomeKind, kindOf, requirePath } from '../../bots/home-paths.ts';
import type { Home } from '../../bots/home-repo.ts';
import { parsed } from '../../bots/import/recipe.ts';
import { textOf } from '../../bots/import/registry.ts';
import { COLOURS, SHAPES } from '../../bots/look.ts';
import { isBotSlug, isSpace } from '../../bots/names.ts';
import { isSignedFor, wayOf } from '../../bots/needs-proposal.ts';
import { type Makers, type NewBot, makeBot, requireNew, textOfNew } from '../../bots/new-bot.ts';
import type { ProposalDraft, Proposals } from '../../bots/proposals.ts';
import {
  type PictureFrom,
  type SaidPictureParts,
  type Unchanged,
  changeAsSaid,
} from '../../bots/said-picture.ts';
import { recipeOf, recipeText } from '../../bots/recipe-export.ts';
import { MAX_RECIPE_BYTES, RECIPE_FORM, folderOf, readRecipe } from '../../bots/recipe.ts';
import type { Bot, Roster } from '../../bots/roster.ts';
import { rightAt } from '../../bots/rights.ts';
import { starter, starters } from '../../bots/starters.ts';
import { audienceOfRun, mayHearFile } from '../../engine/automation-visibility.ts';
import { actionContent } from '../../engine/freeze.ts';
import { type Reader, readAction } from '../../engine/rows.ts';
import type { Action } from '../../engine/types.ts';
import type { Workspace } from '../../engine/workspace.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { isFromOutside, isStrangers, labelsOfText } from '../../bots/text-origin.ts';
import type { PolicyChanges } from '../../policy/changes.ts';
import { ownersRun } from '../../policy/owners-run.ts';
import { masked, requireNoValue, unmasked } from '../../vault/file-text.ts';
import { registerFacts } from '../../policy/index.ts';
import { names } from '../../policy/settings.ts';
import type { Clock, Redactor } from '../../ports.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import { endInterview, requireTold } from '../../bots/designer/interview.ts';
import { talkOf } from '../../bots/designer/talk.ts';
import { isReserved } from '../files/attachments.ts';
import type { LabelStore, Tool, ToolContext, ToolResult } from '../types.ts';
import { correctionsIn, hasForeignLine } from './corrections.ts';
import { DESIGN, type DesignArgs, designing } from './design.ts';
import { TAKE, type TakeArgs, draftOfTaken, pageOfRecipe, taskFileFrom, taskIn } from './tasks.ts';

const NAME = 'bot_admin';
const NONE = { readsPrivate: false, returnsUntrusted: false };

export interface BotAdminParts extends Makers {
  store: () => Store;
  blobs: () => BlobStore;
  redactor: () => Redactor;
  labels: () => Pick<LabelStore, 'read'>;
  repo: Home;
  roster: Roster;
  edits: Edits;
  proposals: () => Proposals;
  policy: () => Pick<PolicyChanges, 'stageFor'>;
  clock: Clock;
  workspace: () => Pick<Workspace, 'write'>;
  /** What a draft of a bot here is held against. */
  draft: DraftParts;
  /** Cuts a picture for a bot, on this Mac. */
  draw: SaidPictureParts['draw'];
}

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const names64 = { type: 'array', items: text(64) };
const CREATE = {
  type: 'object',
  properties: {
    slug: { ...text(64), description: 'Short name of the new bot: small letters, digits and -' },
    spaces: {
      ...{ ...names64, minItems: 1, maxItems: 2 },
      description: 'work, personal or both. Without it: the space of this chat',
    },
    starter: { type: 'string', enum: starters(), description: 'A bot that ships with this program' },
    recipeBlob: {
      ...text(64),
      description: 'SHA-256 of a recipe file that is in this chat, attached or on a file card',
    },
    name: text(40),
    role: { ...text(100), description: 'One line on what it is for' },
    soul: text(2000),
    memory: text(2200),
    tools: { type: 'array', items: text(128), maxItems: 100 },
    look: {
      type: 'object',
      properties: { shape: { type: 'string', enum: SHAPES }, colour: { type: 'string', enum: COLOURS } },
      required: ['shape', 'colour'],
      additionalProperties: false,
    },
    model: {
      type: 'object',
      properties: { primary: text(300), background: text(300), writing: text(300) },
      additionalProperties: false,
    },
    mode: { type: 'string', description: 'Ignored: only the owner sets it' },
    grants: { type: 'array', items: {}, description: 'Ignored: only the owner gives them' },
    interview: {
      ...text(64),
      description: 'Of design, when it led to this bot: it ends here. Not needed when the draft names it',
    },
    reason: text(300),
  },
  required: ['slug', 'reason'],
  additionalProperties: false,
};
const EDIT = {
  type: 'object',
  properties: {
    bot: text(64),
    path: {
      ...text(400),
      description:
        'In the folder of the bot. SOUL.md is read in all its spaces; what belongs to one space goes to memory/<space>/MEMORY.md or a note',
    },
    newText: { type: 'string', maxLength: 100_000 },
    baseCommit: { type: 'string', maxLength: 64, description: 'The commit of the text that you changed' },
    reason: text(300),
  },
  required: ['bot', 'path', 'newText', 'baseCommit', 'reason'],
  additionalProperties: false,
};
const READ = {
  type: 'object',
  properties: {
    bot: { ...text(64), description: 'Yourself, unless another one is named' },
    path: {
      ...text(400),
      description: 'In the folder of the bot, such as SOUL.md. Without it: which files there are',
    },
  },
  additionalProperties: false,
};
const PICTURE = {
  type: 'object',
  properties: {
    bot: { ...text(64), description: 'Yourself, unless another one is named' },
    which: {
      ...{ type: 'integer', minimum: 1, maximum: 20 },
      description: 'Of several pictures in the message: which one, from 1',
    },
    from: {
      ...{ type: 'string', enum: ['sent', 'made', 'before'] },
      description:
        'sent: the picture that the owner sent in this chat, if nothing is said. made: the newest one that you made and showed here. before: the look that stood before this one',
    },
    remove: { type: 'boolean', description: 'Take the picture away, so that the drawn face is back' },
  },
  additionalProperties: false,
};
const BRING = { type: 'object', properties: {}, additionalProperties: false };
const MAX_OLD_BYTES = 1_000_000;
const EXPORT = {
  type: 'object',
  properties: {
    bot: text(64),
    includeNotes: { type: 'boolean' },
    task: {
      ...text(64),
      description: 'The name of one task of the bot: only that is saved, for somebody else',
    },
  },
  required: ['bot'],
  additionalProperties: false,
};

interface CreateArgs {
  slug: string;
  spaces?: string[];
  starter?: string;
  recipeBlob?: string;
  name?: string;
  role?: string;
  soul?: string;
  memory?: string;
  tools?: string[];
  look?: { shape: string; colour: string };
  model?: Record<string, string>;
  interview?: string;
}
interface ExportArgs {
  bot: string;
  includeNotes?: boolean;
  task?: string;
}
interface EditArgs {
  bot: string;
  path: string;
  newText: string;
  baseCommit: string;
  reason: string;
}

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};
const blocked = (why: string): never => {
  throw new XinuError('policy_blocked', why);
};
const answer = (value: JsonObject, more: Partial<ToolResult> = {}): ToolResult => ({
  ...{ content: [{ type: 'text', text: JSON.stringify(value) }], origin: 'system' },
  ...more,
});

/** With what a bot makes another one, reads its own texts, asks for a change of them, and gives a bot away as a file. */
export function botAdmin(o: BotAdminParts): Tool {
  const design = designing(o);
  /** The folder that a call asks for, and whether it came from a file of somebody else. */
  async function wanted(args: CreateArgs, ctx: ToolContext): Promise<NewBot> {
    const { slug } = args;
    const spaces = spacesOf(args, ctx);
    const now = o.clock.now();
    if (!isBotSlug(slug)) wrong('slug', 'is no short name');
    if (!spaces.every(isSpace) || new Set(spaces).size < spaces.length) wrong('spaces', 'are work, personal');
    const { recipe, draft, interview } = await recipeFor(args, ctx);
    const bot = o.store().readTx((r) => {
      const made =
        draft === undefined
          ? folderOf(recipe, { slug, spaces, check: (p, t) => o.repo.check(p, t) })
          : checkedDraft(r, o.draft, { text: draft, slug, spaces });
      const isDraft = draft !== undefined || args.name !== undefined;
      const about = { threadId: ctx.threadId, now, isDraft };
      return withTalk(made.bot, talkOf(r, { ...about, ...(interview === undefined ? {} : { interview }) }));
    });
    if (args.model === undefined) return bot;
    const models = Object.entries(args.model).map(([role, ref]) => {
      const cut = ref.indexOf('/');
      return [role, { provider: ref.slice(0, cut), model: ref.slice(cut + 1) }] as const;
    });
    const path = `bots/${slug}/BOT.yaml`;
    return {
      ...bot,
      files: bot.files.map((f) => {
        if (f.path !== path) return f;
        const { file, says } = readBot(f.text ?? '');
        const made = writeBot({ ...file, model: { fallback: [], ...Object.fromEntries(models) } }, says);
        o.repo.check(path, made);
        return { path, text: made };
      }),
    };
  }
  /** `draft`: the words of a file that a bot wrote here. A file of somebody else is an import, and loses what it may not say. */
  async function recipeFor(
    args: CreateArgs,
    ctx: ToolContext,
  ): Promise<{ recipe: BotRecipe; draft?: string; interview?: string }> {
    const { recipeBlob, name, soul } = args;
    const named = args.interview === undefined ? {} : { interview: args.interview };
    const ways = [args.starter, recipeBlob, name].filter((x) => x !== undefined);
    if (ways.length !== 1) wrong('starter', 'or recipeBlob or name: give one of the three');
    if (args.starter !== undefined) return { recipe: starter(args.starter), ...named };
    if (recipeBlob !== undefined) {
      if (!o.store().readTx((r) => isAttached(r, ctx.threadId, recipeBlob)))
        throw new XinuError('not_found', 'no such file in this chat', { field: 'recipeBlob' });
      const draft = await textOf(o.blobs(), recipeBlob, MAX_RECIPE_BYTES);
      if (!isDraft(ctx, recipeBlob, draft)) return { ...readRecipe(parsed(draft)), ...named };
      const { given, interview: ofDraft } = draftOf(draft);
      const interview = interviewOf(args.interview, ofDraft);
      return { ...readRecipe(given), draft, ...(interview === undefined ? {} : { interview }) };
    }
    if (name === undefined || soul === undefined) return wrong('soul', 'goes with name');
    const { recipe } = readRecipe({
      schemaVersion: 1,
      profile: {
        ...{ name, soul },
        ...(args.role === undefined ? {} : { role: args.role }),
        ...(args.look === undefined ? {} : { look: args.look }),
      },
      memory: { core: args.memory ?? '', notes: [] },
      ...{ skills: [], automations: [], plugins: [], gettingStarted: '', tools: args.tools ?? [] },
    });
    return { recipe, ...named };
  }
  const isDraft = (ctx: ToolContext, sha: string, text: string): boolean =>
    (parsed(text) as { exportedAt?: unknown } | null)?.exportedAt === undefined &&
    o.store().readTx((r) => writtenHere(r, ctx.threadId, sha)) !== null;

  async function create(args: CreateArgs & JsonObject, ctx: ToolContext): Promise<ToolResult> {
    const { key, approved } = ctx;
    if (key === undefined || approved === undefined) throw new EffectNotApplied();
    const { interview } = await recipeFor(args, ctx);
    const made = o.store().tx((t) => {
      const row = t
        .prepare(
          "SELECT device_id, body, key_id, signature FROM approvals WHERE action_id = ? AND decision <> 'deny' ORDER BY rowid DESC LIMIT 1",
        )
        .get([key]);
      // Nothing but the owner's own signature on this very text makes a bot.
      if (row === undefined || typeof row['body'] !== 'string') throw new EffectNotApplied();
      const { labels } = o.labels().read(ctx.threadId);
      const { recipeBlob } = args;
      const file = recipeBlob === undefined ? { isOutside: false } : writtenHere(t, ctx.threadId, recipeBlob);
      if (interview !== undefined) {
        const here = { threadId: ctx.threadId, now: o.clock.now() };
        requireTold(t, interview, here);
        endInterview(t, interview, here);
      }
      return makeBot(t, o, {
        text: new TextDecoder().decode(approved.payload),
        signed: {
          ...{ body: row['body'], keyId: String(row['key_id']), signature: String(row['signature']) },
          action: actionContent(readAction(t, key)),
        },
        deviceId: String(row['device_id']),
        actor: { kind: 'bot', bot: ctx.bot, runId: ctx.runId },
        origin: file === null ? 'imported' : labels.untrusted || file.isOutside ? 'untrusted' : 'agent',
        told: {
          actionId: key,
          ...(args.recipeBlob === undefined ? {} : { recipeBlob: args.recipeBlob }),
          ...(args.starter === undefined ? {} : { starter: { slug: args.starter, version: o.version() } }),
        },
      });
    });
    const ignored = ['mode', 'grants'].filter((k) => args[k] !== undefined);
    const { slug, commit } = made;
    const routines = made.paths.filter((path) => path.endsWith('/automation.json')).length;
    return answer(
      {
        ...{ status: 'created', slug, commit },
        ...(ignored.length === 0 ? {} : { ignored }),
        ...(routines === 0
          ? {}
          : {
              routines,
              note: 'Its routines are off. The owner turns them on together, with one signature.',
            }),
      },
      { receipt: { level: 'read_back', ref: { commit }, at: made.at } },
    );
  }

  /** A bot of this run's space. That another one exists is not told. */
  const botHere = (r: Reader, slug: string, ctx: ToolContext): Bot => {
    const bot = o.roster.find(r, slug);
    if (bot === null || !bot.rights.spaces.includes(ctx.space))
      throw new XinuError('not_found', 'no such bot works in this space');
    if (bot.state === 'archived')
      throw new XinuError('conflict', 'this bot is put away', { reason: 'archived' });
    return bot;
  };
  /** The primary bot, and one whose list of tools names the operation, may do it for the others too (rule 15). */
  const forOthers = (r: Reader, slug: string, operation: string): boolean => {
    const own = o.roster.find(r, slug)?.rights;
    return own !== undefined && (own.primary || names(own.allow ?? [], NAME, operation));
  };

  /** The texts of a bot with the commit that `propose_edit` wants, as far as they are read in this space. */
  function read(args: { bot?: string; path?: string }, ctx: ToolContext): ToolResult {
    const slug = args.bot ?? ctx.bot;
    return o.store().readTx((r) => {
      const { rights } = botHere(r, slug, ctx);
      const isOwn = slug === ctx.bot;
      if (!isOwn && !forOthers(r, ctx.bot, 'read')) blocked('a bot reads only its own files');
      const isAll = isOwn || o.roster.find(r, ctx.bot)?.rights.primary === true;
      const view = o.repo.view(r);
      const root = `bots/${slug}/`;
      const there = audienceOfRun(r, ctx.runId);
      const textIn = (path: string): string | null => {
        // Work of another talk that is private is not there for this one, not even by its name.
        if (!mayHearFile(r, there, path)) return null;
        const kind = kindOf(path);
        const now = view?.read(path) ?? '';
        if (kind === null || (!isAll && !OF_ANOTHER.includes(kind))) return null;
        if (kind === 'corrections') return correctionsIn(r, now, { space: ctx.space, works: rights.spaces });
        return isReadIn(r, o, path, now, ctx.space) ? now : null;
      };
      const files = (view?.list(root) ?? []).filter((path) => textIn(path) !== null);
      const commitOf = (path: string): string => o.repo.lastChange(r, path)?.commit ?? '';
      if (args.path === undefined) {
        // The name of a file may be the words of whoever sent the bot.
        const outside = files.some((path) => originsOf(r, path).some((x) => x !== 'owner' && x !== 'agent'));
        return answer(
          {
            bot: slug,
            files: files.map((path) => ({ path: path.slice(root.length), commit: commitOf(path) })),
          },
          { labels: labelsOfText({ outside, space: ctx.space }) },
        );
      }
      const path = args.path.startsWith(root) ? args.path : root + args.path;
      const found = files.includes(path) ? textIn(path) : null;
      if (found === null)
        throw new XinuError('not_found', 'there is no such file for this chat', { field: 'path' });
      const isTheirs =
        kindOf(path) === 'skill' ? isStrangers(r, o.repo, path) : isFromOutside(r, o.repo, path, found);
      const outside = isTheirs || hasForeignLine(kindOf(path), found);
      const labels = labelsOfText({ outside, space: ctx.space });
      return answer(
        {
          bot: slug,
          path: path.slice(root.length),
          commit: commitOf(path),
          text: masked(o.redactor(), path, found),
        },
        { labels: isSensitive(found) ? { ...labels, private: true, privateSources: ['note'] } : labels },
      );
    });
  }

  function proposeEdit(args: EditArgs, ctx: ToolContext): ToolResult {
    const root = `bots/${args.bot}/`;
    const path = args.path.startsWith(root) ? args.path : root + args.path;
    const said = o.store().tx((t): JsonObject => {
      const target = botHere(t, args.bot, ctx);
      const kind = requirePath(path);
      const { labels, sources } = o.labels().read(ctx.threadId);
      const isOwners = ownersRun(t, ctx.runId) !== null;
      const way = wayOf({
        ...{ by: 'bot', origin: 'agent', kind, tainted: labels.untrusted },
        ...{ own: args.bot === ctx.bot, forOthers: forOthers(t, ctx.bot, 'propose_edit') },
      });
      if (way !== 'proposal') blocked('a bot does not change this file');
      o.edits.requireBase(t, path, args.baseCommit);
      // It read the names of what the file holds, and gives them back in the lines that it leaves alone.
      const newText = unmasked(o.redactor(), path, o.repo.view(t)?.read(path) ?? null, args.newText);
      requireSpace(t, path, kind, newText, ctx.space);
      o.repo.check(path, newText);
      const { files, items } = o.edits.sort(t, [{ path, text: newText }]);
      const reason = args.reason.replaceAll(/\s+/g, ' ').trim();
      if (items.length > 0) {
        const isMode = items.every((i) => rightAt(i.key)?.right === 'mode') && files.length === 0;
        if (!isOwners && !(isMode && ctx.attended))
          blocked('what a bot may do is changed when the owner says so, and nobody has said it in this work');
        const from = labels.untrusted ? 'A text from outside was read before this. ' : '';
        const asked = {
          ...{ threadId: ctx.threadId, runId: ctx.runId, bot: target.slug, by: ctx.bot },
          reason: `${from}${reason}`,
        };
        return {
          ...{ status: 'pending', pendingId: o.policy().stageFor(t, items, asked, labels) },
          // One sheet has the rights alone. The rest is a text, and waits as one.
          ...(files.length === 0
            ? {}
            : {
                left: 'Only what the bot may do was put before the owner. Propose the other lines again, alone',
              }),
        };
      }
      if (files.length === 0)
        throw new XinuError('conflict', 'nothing would change', { reason: 'unchanged' });
      const elsewhere =
        kind === 'memory' || kind === 'note' ? [] : target.rights.spaces.filter((s) => s !== ctx.space);
      const also = elsewhere.map((s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`).join(' and ');
      const drafted = draftOfFiles(t, { home: o.repo, roster: o.roster }, files);
      const asks = isSignedFor({ kind, tainted: labels.untrusted });
      const proposalId = o.proposals().queue(t, {
        ...{ kind: KIND_OF[kind] ?? 'home_edit', origin: 'agent', tainted: labels.untrusted, labels },
        ...drafted,
        ...(asks ? { change: { ...(drafted.change as JsonObject), asks: true } } : {}),
        source: {
          ...{ bot: target.slug, by: ctx.bot, threadId: ctx.threadId, runId: ctx.runId, reason: args.reason },
          ...(elsewhere.length > 0 ? { alsoReadIn: elsewhere } : {}),
          ...(labels.untrusted ? { from: sources.map((s) => ({ ...s })) } : {}),
        },
        oneLine: `${also === '' ? '' : `Also read in ${also}. `}${reason}`.slice(0, 200),
      });
      return { status: 'queued', proposalId };
    });
    return answer(said);
  }
  /** What is written of one space stays there, though the folder of the bot has files of both. */
  function requireSpace(r: Reader, path: string, kind: HomeKind, newText: string, space: string): void {
    if (kind === 'memory' && !path.endsWith(`/memory/${space}/MEMORY.md`))
      blocked('this memory is of another space');
    if (kind !== 'note') return;
    const there = o.repo.view(r)?.read(path) ?? null;
    if (spaceOfNote(newText) !== space || (there !== null && spaceOfNote(there) !== space))
      blocked(`a note names its space in its first lines, here: space: ${space}`);
  }

  /** Only where the owner has said it, or signed an automation for it. Anywhere else nothing changes, and nobody is asked. */
  async function setPicture(
    args: { bot?: string; from?: PictureFrom; which?: number; remove?: boolean },
    ctx: ToolContext,
  ): Promise<ToolResult> {
    const bot = o.store().readTx((r) => botHere(r, args.bot ?? ctx.bot, ctx));
    const changed = await changeAsSaid(o, {
      ...{ bot, threadId: ctx.threadId, runId: ctx.runId },
      ...{ from: args.from ?? 'sent', isRemoval: args.remove === true },
      ...(args.which === undefined ? {} : { which: args.which }),
    });
    if ('unchanged' in changed)
      return answer({ status: 'unchanged', bot: bot.slug, note: UNCHANGED[changed.unchanged] });
    return answer({
      ...{ status: 'changed', bot: bot.slug, commit: changed.commit },
      note: 'The owner sees one line about it, with Undo',
    });
  }

  /** What leaves is only written here: the owner sees the file, and what is in it, before it goes anywhere (rule 27). */
  async function exported(args: ExportArgs, ctx: ToolContext): Promise<ToolResult> {
    const { name, text, page, told } = o.store().readTx((r) => {
      const bot = botHere(r, args.bot, ctx);
      if (args.bot !== ctx.bot && !forOthers(r, ctx.bot, 'export')) blocked('a bot gives only itself away');
      const there = audienceOfRun(r, ctx.runId);
      const [now, redactor] = [o.clock.now(), o.redactor()];
      if (args.task !== undefined) {
        const of = { bot: args.bot, task: args.task, space: ctx.space };
        const { left, ...file } = taskFileFrom(
          r,
          { repo: o.repo, redactor, at: now, mayHear: (path) => mayHearFile(r, there, path) },
          of,
        );
        return { ...file, told: { staysHere: left } };
      }
      const view = o.repo.view(r);
      if (view === null) throw new XinuError('conflict', 'there is nothing to export yet');
      const { recipe, removed } = recipeOf(r, {
        mayHear: (path) => mayHearFile(r, there, path),
        ...{ bot, space: ctx.space, view, includeNotes: args.includeNotes === true, now, redactor },
      });
      return {
        ...{ name: `${args.bot}${RECIPE_FORM}`, text: recipeText(recipe), page: pageOfRecipe(recipe) },
        told: { removed: removed.map((x) => ({ ...x })) },
      };
    });
    const data = new TextEncoder().encode(text);
    if (data.byteLength > MAX_RECIPE_BYTES)
      throw new XinuError('invalid_argument', 'the bot is too large for one file');
    const labels: Labels = {
      ...o.labels().read(ctx.threadId).labels,
      spaces: [ctx.space],
    };
    await o.workspace().write(ctx.runId, data, { relPath: `files/${name}`, origin: 'agent', labels });
    const { sha256: blob } = o
      .store()
      .tx((t) => o.blobs().putIn(t, data, { mediaType: 'application/json', origin: 'agent', labels }));
    const cardId = ctx.cards.create('file', { blob, name, ...(page === null ? {} : { preview: page }) });
    // As the file tools take it, which begin in `files/`.
    return answer({ path: name, cardId, ...told });
  }

  /** A task that somebody sent waits for the owner's yes, whatever the bot makes of it. */
  async function takeTask(args: TakeArgs, ctx: ToolContext): Promise<ToolResult> {
    const isHere = o
      .store()
      .readTx((r) => isAttached(r, ctx.threadId, args.blob) && !isReserved(r, args.blob, ctx));
    if (!isHere) throw new XinuError('not_found', 'no such file in this chat', { field: 'blob' });
    const taken = await taskIn(o.blobs(), args.blob, o.clock.now());
    const { bot, space, threadId, runId } = ctx;
    const proposalId = o.store().tx((t) => {
      const draft = draftOfTaken(t, o, taken, { bot, space, threadId, runId, ...args });
      return o.proposals().queue(t, draft);
    });
    return answer({ status: 'queued', proposalId, leftOut: taken.left });
  }

  /**
   * The bots of another program, out of what the owner has pasted or attached last: a draft of each, with its own words. It
   * makes none. Each is shown on a card and signed like any other draft. What they sent with the name of a model that never
   * answered was for that one alone (R-736).
   */
  async function bringOver(ctx: ToolContext): Promise<ToolResult> {
    const pieces = o.store().readTx((r) => {
      const rows = r
        .prepare(
          `SELECT m.id, m.blocks FROM messages m JOIN devices d ON d.id = m.device_id AND d.is_owners = 1
           WHERE m.thread_id = ? AND m.role = 'owner' AND m.id NOT IN (${HIDDEN}) ORDER BY m.n DESC LIMIT 20`,
        )
        .all([ctx.threadId]);
      const open = openTo(
        r,
        workOf(r, ctx.runId),
        rows.map((m) => String(m['id'])),
      );
      const own = rows.filter((m) => open.has(String(m['id'])));
      const each = own.map((m) => piecesOf(JSON.parse(String(m['blocks'])) as MessageBlock[]));
      return each.find((x) => x.length > 0) ?? [];
    });
    const texts: OldText[] = [];
    for (const piece of pieces)
      texts.push(
        ...('text' in piece
          ? oldTextsIn(piece.text)
          : oldTextsIn(await textOf(o.blobs(), piece.blob, MAX_OLD_BYTES), piece.name)),
      );
    if (texts.length === 0)
      throw new XinuError(
        'not_found',
        'the owner has pasted or attached no text of a bot here. Ask them for it: a text, or a .md, .txt or .json file',
      );
    if (texts.length > MOST_OLD)
      throw new XinuError(
        'invalid_argument',
        `these are ${texts.length} bots, and ${MOST_OLD} at most are taken over at once. A whole installation is brought in as a folder, on the page Import`,
      );
    const labels = labelsOfText({ outside: true, space: ctx.space });
    const clean = (words: string): string =>
      o.redactor().redact(words, 'store', { thread: ctx.threadId }).text;
    const taken = new Set(o.store().readTx((r) => o.roster.all(r).map((b) => b.slug)));
    const bots: JsonObject[] = [];
    for (const text of texts) {
      const { slug: wished, recipe, notes } = carried(text, clean);
      let slug = wished;
      for (let n = 2; taken.has(slug); n++) slug = `${wished}-${n}`;
      taken.add(slug);
      const path = `${slug}${RECIPE_FORM}`;
      const data = new TextEncoder().encode(recipeText(recipe));
      await o.workspace().write(ctx.runId, data, { relPath: `files/${path}`, origin: 'agent', labels });
      bots.push({ path, slug, name: recipe.profile.name, notes });
    }
    const note =
      'Nothing is made yet. Show each file with send_card.file, as it is. Leave the words of its soul alone unless the owner wants them changed. Its list of tools is empty: name those that its job needs, after you have read the text.';
    return answer({ bots, note }, { labels });
  }

  return {
    name: NAME,
    load: 'deferred',
    description:
      'Design a bot with the owner and ask them what is missing for it, make a new bot, read the texts of a bot (its soul, memory, notes, corrections and settings) and propose a change of one, change the picture of a bot, save a bot as a recipe file or one of its tasks as a task file, take in a task file that is in this chat, or take over an old bot (bring_over) from text or a file the owner put in this chat. Read a text first: propose_edit takes the whole new text and the commit that read gave. The owner confirms a new bot and each proposed change; BOT.yaml also says what a bot may do: its mode, its tools and whose notes it reads. When the owner wants that changed, in whatever words, propose exactly that line, and they sign it on one sheet. set_picture is in force at once when the owner wants another picture for you or a bot, in whatever words: do not ask again. An automation that is to change a picture names bot_admin.set_picture among its tools, and not all of bot_admin. While you do other work, do of these only what a message of the owner asks for.',
    localSummary: 'Make a bot, read and propose edits, set its picture, import or export bots and tasks.',
    operations: {
      design: { schema: DESIGN, effect: 'internal_write', deletes: false, labels: NONE },
      create: { schema: CREATE, effect: 'external_effect', deletes: false, labels: NONE },
      read: { schema: READ, effect: 'read', labels: 'per_result' },
      propose_edit: { schema: EDIT, effect: 'internal_write', deletes: false, labels: NONE },
      set_picture: { schema: PICTURE, effect: 'internal_write', deletes: false, labels: NONE },
      export: { schema: EXPORT, effect: 'internal_write', deletes: false, labels: NONE },
      take_task: { schema: TAKE, effect: 'internal_write', deletes: false, labels: NONE },
      bring_over: { schema: BRING, effect: 'internal_write', deletes: false, labels: 'per_result' },
    },
    async facts(op, given, ctx) {
      // Nothing else that it does leaves this Mac or needs a yes before it runs.
      if (op !== 'create')
        return {
          ...{ subject: null, risks: [], target: {}, account: null, machine: 'host' },
          payload: new TextEncoder().encode(JSON.stringify(given)),
        };
      const args = given as CreateArgs;
      const bot = await wanted(args, ctx);
      for (const f of bot.files) requireNoValue(o.redactor(), f.path, f.text ?? '');
      o.store().readTx((r) => requireNew(r, o, bot));
      const shown = textOfNew(bot);
      // What is signed is what is kept, so nothing may be taken out of it later.
      if (o.redactor().redact(shown, 'store', { thread: ctx.threadId }).text !== shown)
        throw new XinuError('invalid_argument', 'the texts of a bot hold no secret');
      const payload = new TextEncoder().encode(shown);
      if (payload.byteLength > MAX_SHOWN_BYTES)
        throw new XinuError('invalid_argument', 'this bot is too large to show: import its recipe file');
      return {
        ...{ subject: null, risks: ['new_bot'], account: null, machine: 'host', payload },
        target: { slug: args.slug, spaces: spacesOf(args, ctx) },
      };
    },
    run: (op, args, ctx) =>
      Promise.try(() => {
        if (op === 'design') return design.run(args as DesignArgs, ctx);
        if (op === 'create') return create(args as CreateArgs & JsonObject, ctx);
        if (op === 'read') return read(args as { bot?: string; path?: string }, ctx);
        if (op === 'propose_edit') return proposeEdit(args as EditArgs, ctx);
        if (op === 'set_picture') return setPicture(args as Parameters<typeof setPicture>[0], ctx);
        if (op === 'bring_over') return bringOver(ctx);
        if (op === 'take_task') return takeTask(args as TakeArgs, ctx);
        return exported(args as ExportArgs, ctx);
      }),
    resume: (_op, _args, ctx, end) => Promise.try(() => design.resume(ctx, end)),
    about: 'your bots',
    lookup: (_, action) =>
      Promise.try(() => (o.store().readTx((r) => wasMade(r, action)) ? 'applied' : 'not_applied')),
    summary: (op) => SUMMARY[op] ?? 'Proposing a change',
  };
}

const UNCHANGED: Record<Unchanged, string> = {
  nobody_said:
    'The picture stays: this work has read no message of the owner. Go on, and do not ask them about it',
  in_app:
    'The picture stays: this came by the command line. Tell the owner in one line that they can change it in the app, on the page of the bot, or by asking there',
};
const SUMMARY: Partial<Record<string, string>> = {
  ...{
    design: 'Working out a new bot with you',
    create: 'Making a bot',
    read: 'Reading the texts of a bot',
    export: 'Saving it as a file',
    take_task: 'Reading a task from a file',
    set_picture: 'Changing the picture of a bot',
    bring_over: 'Taking over the text of an old bot',
  },
};
/**
 * Whether a file of a bot is read in this space. One that belongs to a space says so by its path or in its first lines;
 * what says nothing of it, though it could be of either, is read in none.
 */
function isReadIn(r: Reader, o: BotAdminParts, path: string, now: string, space: string): boolean {
  const kind = kindOf(path);
  if (kind === 'soul' || kind === 'bot') return true;
  if (kind === 'skill')
    return spacesOfName(r, { home: o.repo, roster: o.roster }, path)?.includes(space) ?? true;
  if (kind === 'memory') return path.endsWith(`/memory/${space}/MEMORY.md`);
  if (kind === 'note') return spaceOfNote(now) === space;
  if (kind !== 'automation') return false;
  const spaces = spacesOfFiles(r, { home: o.repo, roster: o.roster }, [{ path, text: now }]);
  return spaces?.length === 1 && spaces[0] === space;
}
/** What a bot that improves the others reads of them: who each is, what it is for, and what the owner corrected. */
const OF_ANOTHER: readonly HomeKind[] = ['soul', 'bot', 'corrections'];

const isSensitive = (note: string): boolean => {
  const said = fieldOf(note, 'sensitive');
  return said !== undefined && said !== false;
};

const KIND_OF: Partial<Record<HomeKind, ProposalDraft['kind']>> = { soul: 'soul', memory: 'memory_file' };

const spaceOfNote = (note: string): unknown => fieldOf(note, 'space');
function fieldOf(note: string, name: string): unknown {
  try {
    return frontOf(note)[name];
  } catch {
    return undefined;
  }
}
const isAttached = (r: Reader, threadId: string, sha: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM file_refs WHERE sha256 = ?2 AND thread_id = ?1
       UNION ALL
       SELECT 1 FROM cards WHERE thread_id = ?1 AND kind = 'file' AND json_extract(body, '$.blob') = ?2 LIMIT 1`,
    )
    .get([threadId, sha]) !== undefined;

/**
 * Of a file on a card that a bot made in this chat: whether it, or what the bot had read by then, came from outside. Null
 * for any other file.
 */
function writtenHere(r: Reader, threadId: string, sha: string): { isOutside: boolean } | null {
  const row = r
    .prepare(
      `SELECT max(json_extract(labels, '$.untrusted')) AS outside FROM cards
       WHERE thread_id = ?1 AND kind = 'file' AND created_by = 'bot' AND json_extract(body, '$.blob') = ?2
         AND NOT EXISTS (SELECT 1 FROM file_refs WHERE sha256 = ?2 AND thread_id = ?1)`,
    )
    .get([threadId, sha]);
  const outside = row?.['outside'];
  return outside === null || outside === undefined ? null : { isOutside: outside !== 0 };
}
const spacesOf = (args: Pick<CreateArgs, 'spaces'>, ctx: Pick<ToolContext, 'space'>): string[] =>
  args.spaces ?? [ctx.space];

/** Whether the run of this action made the bot. A name is used once, so no other bot can be taken for it. */
const wasMade = (r: Reader, { runId, target: { slug } }: Action): boolean =>
  typeof slug === 'string' &&
  r
    .prepare(
      `SELECT 1 FROM home_changes c JOIN home_paths p ON p.n = c.n
       WHERE c.run_id = ? AND c.verb = 'create' AND p.path = ?`,
    )
    .get([runId, `bots/${slug}/BOT.yaml`]) !== undefined;

export function registerBotAdminFacts(): void {
  // No operation of it reads an address or sends anything to one.
  registerFacts(NAME, '*', []);
}
