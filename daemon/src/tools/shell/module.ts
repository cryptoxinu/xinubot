import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../../errors.ts';
import { putNotice } from '../../engine/health.ts';
import type { DaemonModule } from '../../host.ts';
import { registerFacts, registerSubjectRule } from '../../policy/index.ts';
import type {} from '../core-tools.ts';
import type { FileParts } from '../files/parts.ts';
import { canary } from './canary.ts';
import { developerTools } from './developer.ts';
import { type ShellParser, shellParser } from './parse.ts';
import { MacSandbox, type SandboxRunner, endLeftovers } from './runner.ts';
import { commandSubjects, shellTool } from './tool.ts';

declare module '../../host.ts' {
  interface PortMap {
    sandbox: SandboxRunner;
  }
}

/** For tests: what the start tries, in the place of the real one. */
type Canary = typeof canary;

/**
 * The tool `shell`. It has a module of its own, so that a sandbox that cannot be tried or does not hold takes commands
 * away and nothing else (rule 20).
 */
export function coreShellModule(o: { folder: string; canary?: Canary }): DaemonModule {
  let sandbox: MacSandbox | null = null;
  let parse: ShellParser | null = null;
  // Elsewhere there is no sandbox that would need them, and nothing of the kind to look for.
  const developer = process.platform === 'darwin' ? developerTools() : null;
  const workspaces = join(o.folder, 'workspaces');
  return {
    name: 'core-shell',
    core: false,
    requires: ['toolRegistry', 'fileParts'],
    wire(h) {
      const mac = new MacSandbox({ clock: h.clock, log: h.log, developer });
      sandbox = mac;
      h.provide('sandbox', mac);
      let parts: FileParts | null = null;
      h.extend('fileParts', (p) => (parts = p));
      // The extensions run in this order.
      h.extend('toolRegistry', (r) => {
        if (parts === null) throw new XinuError('conflict', 'the file tools are not wired');
        r.register(
          shellTool({
            ...{ ...parts, sandbox: mac, developer },
            ...{ parser: () => parse, redactor: () => h.port('redactor') },
          }),
        );
      });
      registerFacts('shell', '*', []);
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
      await endLeftovers(workspaces, h.log);
      dropOutputs(workspaces);
      const worked = await (o.canary ?? canary)(mac, join(workspaces, '.canary'), t.signal);
      if (!t.live()) return;
      mac.holds(worked.length === 0);
      if (worked.length === 0) return;
      h.log.error('shell.canary', new XinuError('sandbox_unavailable', 'the sandbox does not hold'), {
        worked: worked.join(' '),
      });
      h.store.tx((tx) => {
        const open = tx
          .prepare(
            "SELECT 1 AS n FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
          )
          .get([NOTICE.code]);
        if (open === undefined) putNotice(tx, NOTICE);
      });
    },
    async stop() {
      await sandbox?.stop();
    },
  };
}

const NOTICE = {
  code: 'sandbox_off',
  text: 'Bots run no commands for now: a test at the start showed that the sandbox of this Mac does not hold. Everything else works.',
};

/** What a job had written when the daemon died was not looked through for secrets, so it goes. */
function dropOutputs(folder: string): void {
  const names = (path: string): string[] => {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  };
  for (const run of names(folder))
    for (const job of names(join(folder, run, 'jobs')))
      rmSync(join(folder, run, 'jobs', job, 'output'), { force: true });
}
