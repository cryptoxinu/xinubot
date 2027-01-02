import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import type { EgressCredential } from '../../src/web/egress/proxy.ts';
import { developerTools, jobEnvironment } from '../../src/tools/shell/developer.ts';
import type { KeeperParts } from '../../src/tools/shell/keeper-link.ts';
import type { Reach } from '../../src/tools/shell/profile.ts';
import { type Runtime, ownRuntime } from '../../src/tools/shell/runtime.ts';
import { JOB_LIMITS, type JobResult, type Limits, MacSandbox } from '../../src/tools/shell/runner.ts';
import { type Skip, onMac } from '../../../tools/src/skips.ts';

/** The tests of the real sandbox run on a Mac only. Elsewhere the shell answers `sandbox_unavailable`. */
export const ON_MAC: { skip: Skip } = {
  skip: process.platform !== 'darwin' && onMac('the sandbox is a part of macOS'),
};

export interface Lab {
  /** Everything of this test, as a real path. */
  root: string;
  files: string;
  tmp: string;
  /** A folder that no job was given. */
  outside: string;
  /** A folder of the owner that was mounted for reading. */
  mount: string;
  sandbox: MacSandbox;
  lines: string[];
  run(
    command: string,
    o?: {
      limits?: Partial<Limits>;
      reach?: Partial<Reach>;
      signal?: AbortSignal;
      proxy?: EgressCredential;
      ports?: number[];
      asksPreferences?: true;
      listens?: true;
    },
  ): Promise<JobResult & { text: string; folder: string }>;
}

/** `runtime`: another one than that of the test, given its folder. */
export function sandboxLab(
  t: TestContext,
  runtime?: (root: string) => Runtime,
  keeper?: KeeperParts['keeper'],
): Lab {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'xinu-sandbox-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [files, tmp, outside, mount] = ['ws/files', 'ws/tmp', 'outside', 'mount'].map((p) => {
    mkdirSync(join(root, p), { recursive: true });
    return join(root, p);
  }) as [string, string, string, string];
  const lines: string[] = [];
  const log = createLogger({
    write: (l) => lines.push(l),
    clock: systemClock,
    redactor: new PatternRedactor(),
  });
  const developer = developerTools();
  const sandbox = new MacSandbox({
    clock: systemClock,
    log,
    developer,
    runtime: runtime?.(root) ?? ownRuntime(),
    ...(keeper === undefined ? {} : { keeper }),
  });
  sandbox.holds(true);
  let n = 0;
  return {
    ...{ root, files, tmp, outside, mount, sandbox, lines },
    async run(command, o = {}) {
      const folder = join(root, 'ws/jobs', String(++n));
      mkdirSync(folder, { recursive: true });
      const commandFile = join(folder, 'command');
      writeFileSync(commandFile, command);
      const result = await sandbox.run(
        {
          ...{ folder, commandFile, cwd: files, env: jobEnvironment(tmp, developer) },
          reach: {
            ...{ readFiles: [], readRoots: [mount], writeRoots: [files, tmp], noStart: [], noRead: [] },
            ...o.reach,
          },
          ...(o.proxy === undefined ? {} : { proxy: o.proxy }),
          ...(o.ports === undefined ? {} : { ports: o.ports }),
          ...(o.asksPreferences === undefined ? {} : { asksPreferences: o.asksPreferences }),
          ...(o.listens === undefined ? {} : { listens: o.listens }),
          limits: { ...JOB_LIMITS, timeoutMs: 30_000, ...o.limits },
        },
        o.signal ?? new AbortController().signal,
      );
      return { ...result, folder, text: readFileSync(result.output, 'utf8') };
    },
  };
}
