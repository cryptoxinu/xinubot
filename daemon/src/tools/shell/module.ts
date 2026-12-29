import { join } from 'node:path';
import { XinuError } from '../../errors.ts';
import { putNotice } from '../../engine/health.ts';
import type { DaemonModule, Host } from '../../host.ts';
import type { Clock } from '../../ports.ts';
import { registerFacts, registerStoreAccess, registerSubjectRule } from '../../policy/index.ts';
import type { Tx } from '../../store/index.ts';
import type {} from '../core-tools.ts';
import type { FileParts } from '../files/parts.ts';
import { UNFINISHED, canary } from './canary.ts';
import { developerTools } from './developer.ts';
import { type ShellParser, shellParser } from './parse.ts';
import { ownRuntime } from './runtime.ts';
import type { KeeperParts } from './keeper-link.ts';
import { MacSandbox, type SandboxRunner, endLeftovers } from './runner.ts';
import { type Commands, commandSubjects, shellTool } from './tool.ts';

declare module '../../host.ts' {
  interface PortMap {
    sandbox: SandboxRunner;
    commands: Commands;
  }
}

/** For tests: other parts in the place of the real ones. */
export interface ShellTestParts {
  /** What the start tries. */
  canary?: typeof canary;
  keeper?: KeeperParts['keeper'];
  /** In the place of a minute: between two looks for what could not be ended, and the unit of `UNFINISHED_AFTER`. */
  againMs?: number;
  /** In the place of the sandbox, on a computer that has none. */
  runner?: SandboxRunner;
}

/**
 * The tool `shell`. It has a module of its own, so that a sandbox that cannot be tried or does not hold takes commands
 * away and nothing else (rule 20).
 */
export function coreShellModule(o: { folder: string } & ShellTestParts): DaemonModule {
  let sandbox: MacSandbox | null = null;
  let parse: ShellParser | null = null;
  const developer = developerTools();
  const workspaces = join(o.folder, 'workspaces');
  const kept = {
    records: join(o.folder, 'run', 'processes'),
    ...(o.keeper === undefined ? {} : { keeper: o.keeper }),
  };
  /** The jobs that the look for what others left behind must not touch. */
  const atWork = new Set<string>();
  /** Counts the finds, so that a look which was under way at one does not open the shell again. */
  let finds = 0;
  /** One notice for one event, also when the owner has put it away. */
  let isTold = false;
  let next: ReturnType<Clock['setTimer']> | null = null;
  /** How often in a row the tries of the canary did not come to their end. */
  let unfinished = 0;
  /** What a try found to be open. No later look opens the shell again; only a start does. */
  let holes: string[] = [];

  /** Ends what is left of earlier jobs, and lets commands run when nothing is left and the sandbox holds. */
  async function look(h: Host, mac: MacSandbox, signal: AbortSignal): Promise<void> {
    const before = finds;
    // Also the files that are read just now, and the programs that stay.
    const busy = new Set([...atWork, ...mac.atWork()]);
    const alive = await endLeftovers(workspaces, { clock: h.clock, log: h.log, ...kept, atWork: busy });
    if (signal.aborted || finds !== before) return;
    const files = h.port('workspace');
    for (const runId of alive) files.hold(runId);
    if (alive.length > 0) return later(h, mac, signal);
    files.releaseAll();
    let worked = holes;
    if (holes.length === 0)
      try {
        worked = await (o.canary ?? canary)(mac, join(workspaces, '.canary', 'jobs', 'one'), signal);
      } catch (e) {
        // It has left something, so the next look is under way already, and that one tries again.
        if (finds === before) throw e;
        return h.log.error('shell.canary', e);
      }
    if (signal.aborted) return;
    const isUnknown = worked.length > 0 && worked.every((word) => word === UNFINISHED);
    if (!isUnknown) holes = worked;
    if (finds !== before) return;
    // The job that left it has not come to its end yet. When it does, `onAlive` holds its workspace.
    if (mac.hasAlive) return later(h, mac, signal);
    mac.holds(worked.length === 0);
    isTold = false;
    unfinished = isUnknown ? unfinished + 1 : 0;
    h.store.tx((tx) => {
      settle(tx, STILL_ALIVE.code);
      // A Mac that has just started is busy. The owner hears of it once, when the second time is no better.
      if (unfinished === 2) tell(tx, NOT_TRIED);
      if (!isUnknown) settle(tx, NOT_TRIED.code);
      if (worked.length === 0) settle(tx, NOT_HOLDING.code);
      else if (!isUnknown) tell(tx, NOT_HOLDING);
    });
    if (isUnknown) {
      h.log.info('shell.canary_unfinished', { times: unfinished });
      const minutes = UNFINISHED_AFTER[Math.min(unfinished, UNFINISHED_AFTER.length) - 1] ?? 1;
      again(h, mac, signal, minutes);
    } else if (worked.length > 0)
      h.log.error('shell.canary', new XinuError('sandbox_unavailable', 'the sandbox does not hold'), {
        worked: worked.join(' '),
      });
  }
  /** Something could not be ended: no commands until a later look finds nothing of it. */
  function later(h: Host, mac: MacSandbox, signal: AbortSignal): void {
    finds += 1;
    mac.holds(false);
    // The next start finds it by the note in its folder. The store may be closed by now.
    if (signal.aborted) return;
    if (!isTold) isTold = h.store.tx((tx) => tell(tx, STILL_ALIVE));
    again(h, mac, signal);
  }
  function again(h: Host, mac: MacSandbox, signal: AbortSignal, minutes = 1): void {
    next?.cancel();
    next = h.clock.setTimer(minutes * (o.againMs ?? MINUTE_MS), () => {
      look(h, mac, signal).catch((e: unknown) => {
        h.log.error('shell.look', e);
        if (!signal.aborted) later(h, mac, signal);
      });
    });
  }
  const stopping = new AbortController();
  return {
    name: 'core-shell',
    core: false,
    requires: ['toolRegistry'],
    wants: ['fileParts'],
    wire(h) {
      const mac: MacSandbox = new MacSandbox({
        ...{ clock: h.clock, log: h.log, developer, runtime: ownRuntime(), ...kept },
        onLeft: () => later(h, mac, stopping.signal),
      });
      sandbox = mac;
      h.provide('sandbox', mac);
      let commands: Commands | null = null;
      const known = (): Commands => commands ?? impossible();
      h.provide('commands', {
        wordsOf: (command) => known().wordsOf(command),
        run: (args, input, ctx) => known().run(args, input, ctx),
      });
      let parts: FileParts | null = null;
      h.extend('fileParts', (p) => (parts = p));
      // The extensions run in this order.
      h.extend('toolRegistry', (r) => {
        if (parts === null) throw new XinuError('conflict', 'the file tools are not wired');
        const tool = shellTool({
          ...{ ...parts, sandbox: o.runner ?? mac, developer },
          ...{ parser: () => parse, redactor: () => h.port('redactor'), data: o.folder },
          packages: () => h.optional('packageFetcher') ?? null,
          atWork,
          onAlive(runId, folder) {
            mac.takeOver(folder);
            h.port('workspace').hold(runId);
            later(h, mac, stopping.signal);
          },
        });
        r.register(tool);
        commands = tool.commands;
      });
      registerFacts('shell', '*', []);
      // What an install brings stays in the workspace, which is nobody's but the bot's.
      registerStoreAccess('shell', () =>
        Promise.resolve({ ref: 'workspace', access: 'only_owner', version: '1' }),
      );
      registerSubjectRule('shell', 'run', null, commandSubjects);
    },
    async work(h, t) {
      const mac = sandbox;
      if (mac === null) return;
      const loaded = await shellParser();
      if (!t.live()) return;
      parse = loaded;
      // Elsewhere there is no sandbox, and the tool says so.
      if (process.platform !== 'darwin') return;
      await look(h, mac, AbortSignal.any([t.signal, stopping.signal]));
    },
    async stop() {
      stopping.abort();
      next?.cancel();
      await sandbox?.stop();
    },
  };
}

const impossible = (): never => {
  throw new XinuError('sandbox_unavailable', 'commands are not wired');
};
const MINUTE_MS = 60_000;
/** Minutes until the canary is tried again, so that the tries do not keep a busy Mac busy. The last one stays. */
const UNFINISHED_AFTER = [1, 2, 5, 10];
const NOT_HOLDING = {
  code: 'sandbox_off',
  text: 'Bots run no commands for now: a test showed that the sandbox of this Mac does not hold. Everything else works.',
};
const NOT_TRIED = {
  code: 'sandbox_not_tried',
  text: 'Bots run no commands for now: the sandbox of this Mac could not be checked yet. The check is made again by itself, and commands come back once it passes. Everything else works.',
};
const STILL_ALIVE = {
  code: 'job_alive',
  text: 'Bots run no commands for now: a program that one of them started could not be ended. It has no network and can no longer write files in its workspace. Commands come back by themselves once it is gone; a restart of the Mac ends it for certain.',
};

const openNotices = (t: Tx, code: string): string[] =>
  t
    .prepare(
      "SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
    )
    .all([code])
    .map((row) => String(row['id']));
/** Once, however often it is found. False when there is no place for a notice yet. */
function tell(t: Tx, notice: { code: string; text: string }): boolean {
  return openNotices(t, notice.code).length > 0 || putNotice(t, notice) !== null;
}
function settle(t: Tx, code: string): void {
  for (const id of openNotices(t, code)) t.updateCard(id, { state: 'resolved', resolvedBy: null });
}
