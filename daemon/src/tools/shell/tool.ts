import { existsSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Effect, Json, JsonObject, Labels, Subject } from '@xinu/proto';
import { WORK } from '../../desk/work-open.ts';
import type { Look } from '../../engine/workspace.ts';
import { XinuError } from '../../errors.ts';
import type { Redactor } from '../../ports.ts';
import { placeAttachments } from '../files/attachments.ts';
import { type FileParts, bytes, facts, joined, labelsOutside, provably } from '../files/parts.ts';
import { NONE } from '../labels.ts';
import type { PackageFetcher } from '../packages/fetcher.ts';
import type { Folder } from '../paths/folders.ts';
import { isIn } from '../paths/guard.ts';
import { NeverBegun, requireGoing } from '../limits.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult } from '../types.ts';
import { classify } from './classify.ts';
import { interpreters, jobEnvironment } from './developer.ts';
import { headOf } from '../cut.ts';
import { type Standing, removeMade, standingIn } from './made.ts';
import { leftRunning, missingProgram } from './missing.ts';
import { takeOutput } from './output.ts';
import type { Coming } from '../packages/types.ts';
import { type Installing, approvedIn, bring, comingWith, hadBefore, lineOf, newIn } from './installs.ts';
import type { ShellParser } from './parse.ts';
import { type Brought, type JobPlan, type RunArgs, planJob } from './plan.ts';
import { JOB_LIMITS, type JobResult, type SandboxRunner, type StoppedBy, unavailable } from './runner.ts';
import { wasInstalled } from './used-packages.ts';

const MAX_SECONDS = 600;
/** Beside the time of the job: to put the sandbox up, and to clear away what is left. */
const AROUND_MS = 60_000;
const MOST_CHANGED = 20;
/** Of the scripts from outside on one card: a card holds 64 KB, and a longer text could only be refused there. */
const MOST_SHOWN = 24_000;

export interface ShellParts extends FileParts {
  sandbox: SandboxRunner;
  /** Null until the grammar is loaded. */
  parser: () => ShellParser | null;
  redactor: () => Redactor;
  /** Null in a daemon without a way to the web: then only what lies on the Mac already can be installed. */
  packages: () => PackageFetcher | null;
  developer: string | null;
  /** The data folder of the daemon. */
  data: string;
  /** Closes what a job had that could not be ended, and tells the owner. */
  onAlive: (runId: string, folder: string) => void;
  /** The steps whose job is at work here, from before its folder is there until it is gone. */
  atWork: Set<string>;
}

/** What a command prints is no word of the owner's. Without a network it is no text from outside either (R-535). */
const OWN_OUTPUT: Labels = { ...NONE, untrusted: true, ownFiles: true };
/** An install lays files of strangers into the workspace, and what it prints can be theirs. */
const OF_PACKAGES: Labels = { ...NONE, untrusted: true };

const LIMIT_WORDS: Readonly<Record<StoppedBy, string>> = {
  time: 'it took longer than its time; give more timeoutSeconds, or make it a smaller step',
  cpu: 'it used more processor time than it may',
  output: 'it wrote more than 10 MB of output; send it to a file',
  memory: 'it used more than 1 GB of memory',
  processes: 'it started more than 64 processes at once',
  disk: 'it wrote more than 1 GB to the disk',
};

/**
 * Something of the owner's that a command reads from its standard input (L82b). It can print it or write it down in any
 * form, so nobody hears more of such a command than how it ended.
 */
export interface CommandInput {
  value: Uint8Array;
  /** Right before the command begins. When it throws, nothing was run. */
  begins(): void;
}
/** Runs a command that reads something out of the vault. */
export interface Commands {
  /** Its words. Throws for one that gets nothing: more than one simple command, an install, or what is never run. */
  wordsOf(command: string): string[];
  run(args: RunArgs, input: CommandInput, ctx: ToolContext): Promise<ToolResult>;
}

/** Runs a command in a sandbox that can write only the workspace of its run and has no network (rules 14 to 25). */
export function shellTool(p: ShellParts): Tool & { commands: Commands } {
  const parser = (): ShellParser => {
    const parse = p.parser();
    if (parse === null) throw unavailable();
    return parse;
  };

  const effect = (args: unknown): Effect => {
    const { command, environment } = args as RunArgs;
    // It is only told that there is none.
    if (environment === 'container') return 'read';
    switch (classify(command, parser()).class) {
      case 'read_only':
        return 'read';
      case 'workspace':
        return 'internal_write';
      case 'install':
      case 'refuse':
        return 'external_effect';
    }
  };

  /** A command can read anything in a folder that it was given, so one file from outside in there is enough. */
  async function labelsOfMount(f: Folder, ctx: ToolContext): Promise<Labels> {
    const labels = labelsOutside({ folderId: f.id });
    const inside = p.folders.list(ctx.space).filter((x) => isIn(x.path, f.path));
    const isOutside = await p.outside.anyIn({ path: f.path, ids: [f.id, ...inside.map((x) => x.id)] });
    return isOutside ? labels : { ...labels, ownFiles: true };
  }

  async function stated(args: RunArgs, ctx: ToolContext): Promise<ActionFacts> {
    const common = { risks: [], account: null, machine: 'host', payload: bytes(args.command) };
    if (args.environment === 'container') return { ...common, subject: null, target: {} };
    await placeAttachments(p, ctx);
    const plan = await planJob(p, parser(), args, ctx);
    const { packages, argv } = plan.report;
    const isBrought = plan.brought.length > 0;
    const fetcher = p.packages();
    const coming =
      packages.length === 0 || fetcher === null
        ? null
        : await comingWith({ parts: p, parse: parser(), fetcher, developer: p.developer }, plan, ctx);
    const { fresh, isKnown } = p.store().readTx((r) => {
      const fresh = coming?.packages.filter((x) => !hadBefore(r, ctx.bot, x)) ?? null;
      const wasHere = packages.every((x) => wasInstalled(r, ctx.bot, x));
      return { fresh, isKnown: wasHere && (fresh ?? []).length === 0 };
    });
    // Without a look at the source nobody knows what would come, so it counts as new.
    const isNew = packages.length > 0 && (fresh === null ? !isKnown : fresh.length > 0);
    const installs = isNew && fresh !== null ? newIn(fresh) : undefined;
    const target = {
      ...(installs === undefined ? {} : { installs: installs.map(lineOf) }),
      ...targetOf(plan),
      ...(coming === null ? {} : { downloads: coming.packages as unknown as Json }),
      ...noteOn(plan, coming),
      // Without it no grant fits: one can cover what this bot has installed before, and never a new package.
      ...(packages.length > 0 && isKnown && argv !== null && !isBrought ? { argv } : {}),
      ...(args.reason === undefined ? {} : { reason: args.reason }),
    };
    return {
      ...{ ...common, target, subject: commandSubjects(target)[0] ?? null },
      // The owner reads the script and says yes to these very bytes, in every mode.
      ...(isBrought
        ? { payload: bytes(shownText(plan, p.redactor(), ctx.threadId)), asksEachTime: true as const }
        : {}),
      // What is new comes in by the owner's order or by their yes to this very list, and by no permission (R-700). Whether
      // they have ordered it is no question for a tool: it says what would really come, and the policy judges.
      ...(isNew ? { risks: ['install' as const] } : {}),
      ...(installs === undefined
        ? {}
        : { installs: installs.map(({ manager, name, version }) => ({ manager, name, version })) }),
      // Pinned by digest and out for seven days: it stays in the workspace of the bot, so full access answers it (R-163).
      ...(coming !== null && coming.young.length === 0 ? { reach: 'own' as const } : {}),
    };
  }

  function wordsOf(command: string): string[] {
    const { class: kind, argv, reason, starts, opaque } = classify(command, parser());
    if (kind === 'refuse') throw new XinuError('invalid_argument', reason);
    if (kind === 'install' || argv === null)
      throw new XinuError(
        'invalid_argument',
        'what reads something out of the vault is one plain command: no pipe, no redirect, no second command, no variable and no install',
      );
    // The bot could write one thing into such a file for the owner's yes, and another one before the next use.
    if (opaque || starts.length > 0)
      throw new XinuError(
        'invalid_argument',
        'what reads something out of the vault starts no file and no code that the owner cannot read in the command itself',
      );
    return argv;
  }

  async function job(args: RunArgs, ctx: ToolContext, input?: CommandInput): Promise<ToolResult> {
    if (!(await p.sandbox.available())) throw unavailable();
    await placeAttachments(p, ctx);
    const plan = await planJob(p, parser(), args, ctx);
    // A command carrying vault input is covered by the vault action's own approval.
    if (
      plan.report.class === 'install' ||
      plan.brought.length > 0 ||
      (input === undefined && ctx.approved !== undefined)
    )
      requireAllowed(plan, ctx);
    // With something of the vault it writes only in the folder of the job, which goes however it ends, also after a crash.
    const reads = input !== undefined || plan.report.class === 'read_only';
    if (!reads) p.room();

    const root = await p.workspaces.open(ctx.runId);
    const folder = join(root, 'jobs', ctx.stepId);
    const held = p.folders.hold(
      ctx.space,
      plan.mounts.map((f) => f.id),
      [],
    );
    p.atWork.add(ctx.stepId);
    try {
      return await inFolder({ plan, args, root, folder, reads, input, closed: held.signal }, ctx);
    } finally {
      held.release();
      p.atWork.delete(ctx.stepId);
      // The command and its output can hold secrets, so nothing of them stays, however it ended.
      if (p.sandbox.isAlive(folder)) p.onAlive(ctx.runId, folder);
      else rmSync(folder, { recursive: true, force: true });
    }
  }

  /** What was approved, and nothing that the command says now, is fetched and laid beside the job. */
  async function installingFor(folder: string, ctx: ToolContext): Promise<Installing> {
    const approved = approvedIn(ctx.approved?.target ?? {});
    if (approved.length === 0) return { readRoots: [], startRoots: [], env: {} };
    const fetcher = p.packages();
    if (fetcher === null)
      throw new XinuError('tool_failed', 'packages cannot be fetched now. Nothing was run');
    return await bring(fetcher, approved, folder, ctx);
  }

  async function inFolder(
    o: {
      plan: JobPlan;
      args: RunArgs;
      root: string;
      folder: string;
      reads: boolean;
      closed: AbortSignal;
      input: CommandInput | undefined;
    },
    ctx: ToolContext,
  ): Promise<ToolResult> {
    const { plan, args, root, folder, reads, input, closed } = o;
    const isInstall = plan.report.packages.length > 0;
    // What only reads has a folder of its own for what programs drop, so that several can run at once.
    const own = join(folder, 'tmp');
    mkdirSync(own, { recursive: true, mode: 0o700 });
    const commandFile = join(folder, 'command');
    writeFileSync(commandFile, plan.command, { mode: 0o600 });
    const [files, tmp] = [join(root, 'files'), join(root, 'tmp')];
    const installing = await installingFor(folder, ctx);
    // An approval covers only the files actually shown to the owner.
    const noRead = plan.report.opaque ? plan.strange : [];
    const reach = {
      readFiles: [],
      readRoots: [...(reads ? [files, tmp] : []), ...installing.readRoots],
      startRoots: installing.startRoots,
      writeRoots: reads ? [own] : [files, tmp],
      noStart: plan.strange,
      noRead,
      owner: {
        layers: p.folders
          .layers(ctx.space)
          .filter((l) => l.folder === null || plan.mounts.some((f) => f.id === l.folder?.id)),
        data: realpathSync.native(p.data),
      },
    };
    const mounted = await Promise.all(plan.mounts.map((f) => labelsOfMount(f, ctx)));
    let before: Look | null = null;
    let began = false;
    // What it could read, it could write into any file, and print.
    const labelsNow = (): Labels =>
      joined([p.workspaces.labelsIn(ctx.runId), ...mounted, isInstall ? OF_PACKAGES : OWN_OUTPUT]);
    let read = labelsNow();
    const beforeStart = async (): Promise<void> => {
      // The job can run the bot's own revised script on a fresh plan. A signed action still binds the exact bytes.
      if (
        input === undefined &&
        (ctx.approved !== undefined || plan.report.starts.length > 0 || plan.report.opaque)
      ) {
        const current = await planJob(p, parser(), args, ctx);
        if (ctx.approved !== undefined || current.brought.length > 0) requireAllowed(current, ctx);
        reach.noStart = current.strange;
        reach.noRead = current.report.opaque ? current.strange : [];
        read = labelsNow();
      }
      if (!reads) before = p.workspaces.look(ctx.runId);
    };
    let result: JobResult;
    let changed: string[] = [];
    let made = { files: 0, bytes: 0 };
    const stood: Standing | null = input === undefined ? null : standingIn([files, tmp]);
    requireGoing(ctx);
    input?.begins();
    try {
      result = await p.sandbox.run(
        {
          ...{ folder, commandFile, cwd: plan.cwd, reach, stopping: ctx.stopping },
          beforeStart,
          onStart: () => {
            began = true;
          },
          ...(input === undefined ? {} : { input: input.value }),
          env: withPrograms(jobEnvironment(reads ? own : tmp, p.developer), installing),
          limits: {
            ...JOB_LIMITS,
            ...(args.timeoutSeconds === undefined ? {} : { timeoutMs: args.timeoutSeconds * 1000 }),
          },
        },
        AbortSignal.any([ctx.signal, closed]),
      );
    } finally {
      // Nothing that arrived while the keeper was starting belongs to a command that never ran.
      if (began && before !== null)
        changed = await p.workspaces.noteChanged(ctx.runId, before, {
          origin:
            mounted.length > 0 || plan.brought.length > 0 || reach.noStart.length > reach.noRead.length
              ? 'untrusted'
              : 'agent',
          labels: joined([p.labels(ctx.threadId), read]),
        });
      // Where no sandbox held it, that goes as well.
      if (began && stood !== null) made = removeMade([files, tmp], stood);
      rmSync(own, { recursive: true, force: true });
    }
    const labels = joined([p.workspaces.labelsIn(ctx.runId), read]);
    const isClosed = closed.aborted && result.status === 'cancelled';
    // The sandbox may not have been up yet, and then there is no output.
    if (result.status === 'cancelled' && !existsSync(result.output))
      throw isClosed ? folderClosed() : new NeverBegun(null);
    if (input !== undefined) return onlyHow({ result, made, labels }, ctx);
    const output = await takeOutput(result.output, {
      ...{ redactor: p.redactor(), workspaces: p.workspaces, runId: ctx.runId },
      threadId: ctx.threadId,
      ...{ name: `output-${ctx.stepId.slice(-8)}.txt`, as: { origin: 'untrusted', labels } },
    });
    const left = result.leftRunning?.map(
      (name) => p.redactor().redact(name, 'store', { thread: ctx.threadId }).text,
    );
    return told(
      { plan, result, output, changed, labels, isClosed, developer: p.developer, left: left ?? [] },
      ctx,
    );
  }

  return {
    commands: {
      wordsOf,
      run: (args, input, ctx) => provably(ctx, () => job(args, ctx, input)),
    },
    name: 'shell',
    description: `Run bash (with ${interpreters(p.developer)}) in your workspace. It reads \`folders\` by id, and has no network but npm or pip3 install.`,
    load: 'always',
    // It can hold a secret that no pattern knows. What the owner approved on a card still says it, and the note of the work
    // names what ran in the words of the model.
    forgets: ['command'],
    operations: {
      run: {
        effect,
        reach: 'own',
        // It can write only the workspace of its run, where nothing is the owner's.
        deletes: false,
        labels: { readsPrivate: false, returnsUntrusted: true },
        timeoutMs: MAX_SECONDS * 1000 + AROUND_MS,
        schema: {
          type: 'object',
          properties: {
            command: { type: 'string', minLength: 1, maxLength: 8000 },
            environment: { type: 'string', enum: ['workspace', 'container'] },
            cwd: { type: 'string', minLength: 1, maxLength: 4096 },
            folders: { type: 'array', items: { type: 'string', maxLength: 64 }, maxItems: 4 },
            timeoutSeconds: { type: 'integer', minimum: 1, maximum: MAX_SECONDS },
            reason: { type: 'string', maxLength: 200 },
          },
          required: ['command'],
          additionalProperties: false,
        },
      },
    },
    notYet: {
      container: {
        kind: 'not_built',
        what: 'Xinu Bot has no containers.',
        nearest: `They run in the workspace${WORK.open ? ", or in the bot's own Mac with `own_mac`" : ''}.`,
        lane: 'L60c',
      },
      packages: {
        kind: 'not_allowed',
        what: 'Xinu Bot installs packages of npm and pip alone, from their usual places.',
        nearest: 'It can install one of these two with your yes.',
      },
    },
    run(_, given, ctx) {
      const args = given as RunArgs;
      if (args.environment === 'container')
        return Promise.resolve({ content: [], origin: 'system', isError: true, notYet: 'container' });
      return provably(ctx, () => job(args, ctx));
    },
    facts: (_, args, ctx) => stated(args as RunArgs, ctx),
    summary: () => 'Running a command',
  };
}

/**
 * What a grant for a command can name: the first words of one simple command, word by word (rule 16). A card offers the
 * program with its subcommand; the owner can have signed a shorter or a longer beginning in Settings.
 */
export function commandSubjects({ argv }: JsonObject): Subject[] {
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((x) => typeof x === 'string')) return [];
  const offered = /^[a-z][\w-]*$/.test(argv[1] ?? '') ? 2 : 1;
  const others = argv.map((_, i) => i + 1).filter((n) => n !== offered);
  return [offered, ...others].map((n) => ({ kind: 'command', prefix: argv.slice(0, n) }));
}

function targetOf(plan: JobPlan): JsonObject {
  const { packages } = plan.report;
  const skills = skillsOf(plan);
  return {
    ...{ environment: 'workspace', command: plan.command, cwd: plan.cwd },
    envNames: Object.keys(jobEnvironment('', null)),
    mounts: plan.mounts.map((f) => ({ folderId: f.id, access: 'read' })),
    packages: packages as unknown as Json,
    runs: plan.runs as unknown as Json,
    ...(plan.brought.length === 0 ? {} : { brought: plan.brought.map((f) => f.path) }),
    ...(skills.length === 0 ? {} : { skills }),
  };
}

/** What stands on the card: the command, and below it whole what others wrote and it would run. */
function shownText(plan: JobPlan, redactor: Redactor, thread: string): string {
  const clean = (text: string): string => redactor.redact(text, 'store', { thread }).text;
  let left = MOST_SHOWN;
  const shown = plan.brought.map(({ path, bytes: size, text }: Brought) => {
    if (text === null) return `${path} (came from outside): a program of ${size} bytes, and no text to read.`;
    const all = clean(text);
    const part = headOf(all, left);
    left -= part.length;
    const rest = part.length < all.length ? '\n… The rest stands in the file.' : '';
    return `${path} (came from outside):\n${part.trimEnd()}${rest}`;
  });
  return [plan.command, ...shown].join('\n\n');
}

/** What the owner should know of the packages before they say yes. */
function noteOn(plan: JobPlan, coming: Coming | null): { note?: string } {
  if (plan.report.packages.length === 0) return {};
  if (coming === null)
    return { note: 'Commands have no network, so a package that is not on this Mac cannot be downloaded.' };
  const { young } = coming;
  const others = coming.packages.flatMap(({ calledAs, name, version }) =>
    calledAs === undefined ? [] : [`${calledAs} is really ${name} ${version}`],
  );
  const notes = [
    ...(others.length === 0 ? [] : [`Another package under this name: ${others.join(', ')}.`]),
    ...(young.length === 0 ? [] : [`Out for less than a week, so few have tried it: ${young.join(', ')}.`]),
  ];
  return notes.length === 0 ? {} : { note: notes.join(' ') };
}

/** The programs that an install brings come first, and an install finds its files by them. */
function withPrograms(
  env: Record<string, string>,
  { startRoots, env: more }: Installing,
): Record<string, string> {
  return { ...env, ...more, PATH: [...startRoots, env['PATH'] ?? ''].join(':') };
}

/** The skills that a started file came with, as their folders are called: the owner sees whose script it is. */
const skillsOf = (plan: JobPlan): string[] => [
  ...new Set(plan.runs.flatMap(({ path }) => /^files\/skills\/([^/]+)\//.exec(path)?.[1] ?? [])),
];

const folderClosed = (): XinuError =>
  new XinuError('not_found', 'a folder that the command needs is not open to you any more. Nothing was run');

/** What runs is what was allowed: the same text at the same place with the same files. */
function requireAllowed(plan: JobPlan, ctx: ToolContext): void {
  if (ctx.approved === undefined) throw new XinuError('policy_blocked', 'this was not allowed');
  const { target } = ctx.approved;
  const now = targetOf(plan);
  const same = Object.entries(now).every(([k, v]) => JSON.stringify(target[k]) === JSON.stringify(v));
  if (!same)
    throw new XinuError(
      'conflict',
      'the command or a file that it starts is not what it was when this was allowed. Nothing was run',
    );
}

function told(
  o: {
    plan: JobPlan;
    result: JobResult;
    output: Awaited<ReturnType<typeof takeOutput>>;
    changed: string[];
    labels: Labels;
    /** The owner took a folder back while it ran. */
    isClosed: boolean;
    developer: string | null;
    left: string[];
  },
  ctx: ToolContext,
): ToolResult {
  const { result, output, changed, plan, isClosed } = o;
  const { status, exitCode, limit, durationMs } = result;
  const finished = status === 'exited';
  const missing = missingProgram(exitCode, output.text, o.developer);
  const left = leftRunning(o.left);
  const refused = finished && exitCode !== 0 && /operation not permitted/i.test(output.text);
  const hints = [
    ...(limit === undefined ? [] : [`Stopped: ${LIMIT_WORDS[limit]}.`]),
    ...(isClosed ? ['Stopped: a folder that it could read is not open to you any more.'] : []),
    ...(refused
      ? [
          'The sandbox lets a command write in the workspace only, and gives it no network and no other files.',
        ]
      : []),
    ...[missing, left].filter((x) => x !== null),
  ];
  const names = changed.map((x) => (x.startsWith('files/') ? x.slice('files/'.length) : `../${x}`));
  return {
    ...{ origin: 'untrusted', labels: o.labels, isError: !finished },
    content: facts(
      {
        ...{ status, ...(exitCode === undefined ? {} : { exitCode }), durationMs },
        omittedBytes: output.omittedBytes,
        ...(output.outputPath === undefined ? {} : { outputPath: output.outputPath }),
        ...(names.length === 0 ? {} : { changed: names.slice(0, MOST_CHANGED) }),
        ...(names.length > MOST_CHANGED ? { changedInAll: names.length } : {}),
        ...(plan.runs.length === 0 ? {} : { runs: plan.runs as unknown as Json }),
        ...(hints.length === 0 ? {} : { hint: hints.join(' ') }),
      },
      output.text,
    ),
    ...receiptOf(result, ctx),
  };
}

/** One that was stopped may have done a part of its work, so it gets none and is never run again (rule 25). */
const receiptOf = ({ status, exitCode }: JobResult, ctx: ToolContext): Pick<ToolResult, 'receipt'> =>
  status === 'exited'
    ? {
        receipt: {
          ...{ level: 'read_back' as const, at: ctx.clock.now() },
          ref: { stepId: ctx.stepId, exitCode: exitCode ?? null },
        },
      }
    : {};

/** Of a command that read something of the vault: how it ended, and how much it printed and wrote. */
function onlyHow(
  o: { result: JobResult; made: { files: number; bytes: number }; labels: Labels },
  ctx: ToolContext,
): ToolResult {
  const { status, exitCode, limit, output } = o.result;
  const outputBytes = statSync(output, { throwIfNoEntry: false })?.size ?? 0;
  return {
    ...{ origin: 'untrusted', labels: o.labels, isError: status !== 'exited' },
    content: facts({
      ...{ status, ...(exitCode === undefined ? {} : { exitCode }) },
      ...(limit === undefined ? {} : { limit }),
      ...{ outputBytes, deletedFiles: o.made.files, deletedBytes: o.made.bytes },
      note: 'It read a secret, so what it printed or wrote is thrown away. The workspace is read-only for it.',
    }),
    ...receiptOf(o.result, ctx),
  };
}
