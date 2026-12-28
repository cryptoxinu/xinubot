import { hostOf } from '../web/egress/addresses.ts';
import type { ToolContext } from '../tools/types.ts';
import { checkInstalledFast, programEntry, thisPlatform } from '../runtime/claude-plan/install.ts';
import { CODEX_PINS } from '../runtime/codex-plan/module.ts';
import { XinuError } from '../errors.ts';
import { AGENT_HOSTS } from './work-hosts.ts';
import type { WorkHands } from './work-hands.ts';
import type { MacWork } from './work.ts';
import type { Project, WorkJob } from './work-rows.ts';

/** So long the vendor's program may take to say who is there, and to name its page. */
const QUICK_MS = 30_000;
/** So long the owner may take at that page. */
const SIGN_IN_MINUTES = 15;
const POLL_MS = 1500;
/** What its page shows and asks for. */
const USER_CODE = /\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/;
/** The login lies in a file of the account for work, as nobody is signed in there who could open a keychain. */
const KEEPS = ['-c', 'cli_auth_credentials_store="file"'];
const NAME = 'codex';

export interface AgentParts {
  /** The data folder. */
  folder: string;
  work: MacWork;
  hands: WorkHands;
  /** For a test: the program itself, without a look at the pins. */
  program?: () => Promise<string>;
}
/** The page of the vendor, on which the owner signs that Mac in. */
export interface SignInPage {
  page: string;
  code: string;
}

/**
 * A coding agent in the bot's own Mac (W11). The vendor's own program does everything, unchanged: it was checked against its
 * pins here, it signs in by itself at the page of the vendor, and what it keeps for that never leaves that Mac. Nothing of
 * the sign-in on this Mac goes there (R-637).
 */
export class WorkAgent {
  readonly #p: AgentParts;
  /** The guest that has the program, and which version. */
  #laid: string | null = null;

  constructor(p: AgentParts) {
    this.#p = p;
  }

  /** The page to sign in at, or the job of the agent. */
  async start(
    project: Project,
    task: string,
    minutes: number | undefined,
    ctx: ToolContext,
  ): Promise<SignInPage | WorkJob> {
    const { work } = this.#p;
    await this.#lay(project, ctx);
    const page = await this.#signIn(project, ctx);
    if (page !== null) return page;
    return work.start(
      {
        ...{ runId: ctx.runId, project, kind: 'agent', agent: 'codex', command: `codex: ${task}` },
        // It runs inside of our own sandbox, and a second one cannot be made in there.
        argv: [
          ...[NAME, ...KEEPS, 'exec', '--skip-git-repo-check', '--color', 'never'],
          ...['--dangerously-bypass-approvals-and-sandbox', '-'],
        ],
        says: new TextEncoder().encode(task),
        ...(minutes === undefined ? {} : { minutes }),
      },
      ctx,
    );
  }

  async #lay(project: Project, ctx: ToolContext): Promise<void> {
    const { attempt } = await this.#p.work.ready(project.space, ctx);
    const mark = `${attempt}:${CODEX_PINS.version}`;
    if (this.#laid === mark) return;
    ctx.progress("Putting Codex into the bot's Mac");
    const from = await (this.#p.program ?? (() => this.#checked()))();
    await this.#p.hands.program({ attempt, project: project.id, name: NAME, from });
    this.#laid = mark;
  }
  async #checked(): Promise<string> {
    const there = await checkInstalledFast({ dataDir: this.#p.folder, pins: CODEX_PINS });
    if (!there.ready)
      throw new XinuError('unsupported', 'Codex is not set up on this Mac yet', { notYet: 'no_codex' });
    return programEntry(there.dir, thisPlatform(), CODEX_PINS);
  }

  /** Null: somebody is signed in there. */
  async #signIn(project: Project, ctx: ToolContext): Promise<SignInPage | null> {
    const { work } = this.#p;
    const ask = (argv: string[], minutes: number): Promise<WorkJob> =>
      work.start(
        {
          ...{ runId: ctx.runId, project, kind: 'sign_in', agent: 'codex', minutes },
          ...{ command: `codex ${argv.join(' ')}`, argv: [NAME, ...KEEPS, ...argv] },
        },
        ctx,
      );
    const there = work.rows.going().find((j) => j.kind === 'sign_in' && j.command.includes('--device-auth'));
    if (there === undefined) {
      const look = await ask(['login', 'status'], 1);
      const end = await work.hold(look.id, QUICK_MS, ctx);
      if (end?.state === 'over' && end.endedBy === 'exit' && end.exitCode === 0) return null;
    }
    const login = there ?? (await ask(['login', '--device-auth'], SIGN_IN_MINUTES));
    for (let waited = 0; waited < QUICK_MS; waited += POLL_MS) {
      const now = await work.hold(login.id, POLL_MS, ctx);
      ctx.signal.throwIfAborted();
      if (now === null || now.endedAt !== null) break;
      const page = pageIn((await work.output(now, { from: 0, most: 16_384 })).text);
      if (page !== null) return page;
    }
    await work.stop(login.id);
    throw new XinuError('provider_auth', 'Codex did not name a page to sign in at. Try again in a while');
  }
}

/** Only a page of the vendor's own is handed on, whatever the program says. */
export function pageIn(said: string): SignInPage | null {
  const code = USER_CODE.exec(said)?.[0];
  const page = (said.match(/https:\/\/[^\s"'<>]+/g) ?? []).find((x) => {
    const host = URL.canParse(x) ? hostOf(new URL(x).hostname) : null;
    return host !== null && (AGENT_HOSTS.codex as readonly string[]).includes(host);
  });
  return code === undefined || page === undefined ? null : { page, code };
}
