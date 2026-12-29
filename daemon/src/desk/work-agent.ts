import { hostOf } from '../web/egress/addresses.ts';
import type { ToolContext } from '../tools/types.ts';
import {
  PINS,
  type Pins,
  checkInstalledFast,
  programEntry,
  thisPlatform,
} from '../runtime/claude-plan/install.ts';
import { CODE, isVendors, pageIn as claudePageIn, whoIn } from '../runtime/claude-plan/sign-in.ts';
import { CODEX_PINS } from '../runtime/codex-plan/module.ts';
import { XinuError } from '../errors.ts';
import { AGENT_HOSTS } from './work-hosts.ts';
import type { WorkHands } from './work-hands.ts';
import { type Going, MOST_OUTPUT, type MacWork } from './work.ts';
import type { Project, WorkJob } from './work-rows.ts';

/** So long the vendor's program may take to say who is there, and to name its page. */
const QUICK_MS = 30_000;
/** So long the owner may take at that page. */
export const SIGN_IN_MINUTES = 15;
const POLL_MS = 1500;
/** What the page of Codex shows and asks for. */
const USER_CODE = /\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/;
/** The login lies in a file of the account for work, as nobody is signed in there who could open a keychain. */
const KEEPS = ['-c', 'cli_auth_credentials_store="file"'];
/** Where Claude Code keeps its sign-in in that Mac, as `WorkPlace.signIn` has it. */
const CLAUDE_KEEPS = '//private/var/xinu-work/signins/**';

export type AgentName = keyof typeof AGENT_HOSTS;
/** The page of the vendor, on which the owner signs that Mac in. */
export interface SignInPage {
  page: string;
  /** What the owner enters at the page. Null: the page shows a code, and the program waits for that one. */
  code: string | null;
}

/** What is different from one vendor's program to the other. */
interface Vendor {
  /** As its maker calls it. */
  name: string;
  pins: Pins;
  notInstalled: `no_${AgentName}`;
  status: string[];
  login: string[];
  /** Whether somebody is signed in, by how `status` ended and what it said. */
  isIn: (exitCode: number | null, said: string) => boolean;
  pageIn: (said: string) => SignInPage | null;
  /** It reads its task. */
  work: string[];
}
const VENDORS: Readonly<Record<AgentName, Vendor>> = {
  codex: {
    ...{ name: 'Codex', pins: CODEX_PINS, notInstalled: 'no_codex' },
    ...{ status: [...KEEPS, 'login', 'status'], login: [...KEEPS, 'login', '--device-auth'] },
    isIn: (exitCode) => exitCode === 0,
    pageIn,
    // It runs inside of our own sandbox, and a second one cannot be made in there.
    work: [
      ...[...KEEPS, 'exec', '--skip-git-repo-check', '--color', 'never'],
      ...['--dangerously-bypass-approvals-and-sandbox', '-'],
    ],
  },
  claude: {
    ...{ name: 'Claude Code', pins: PINS, notInstalled: 'no_claude' },
    ...{ status: ['auth', 'status'], login: ['auth', 'login', '--claudeai'] },
    isIn: (_, said) => whoIn(said) !== null,
    pageIn(said) {
      const page = claudePageIn(said);
      return page === null || !isVendors(page) ? null : { page: page.href, code: null };
    },
    work: [
      // The maker's own way for a closed machine: our sandbox holds it, and nobody is there who could answer.
      ...['-p', '--dangerously-skip-permissions'],
      // What a repository sets up for whoever opens it is no word of the owner, so it is not taken up.
      ...['--setting-sources', 'user', '--strict-mcp-config'],
      // Its own tools read within the same program as its sign-in does. Such a rule holds in every mode.
      ...['--disallowedTools', `Read(${CLAUDE_KEEPS})`, `Edit(${CLAUDE_KEEPS})`],
    ],
  },
};
export const nameOfAgent = (agent: AgentName): string => VENDORS[agent].name;

export interface AgentParts {
  /** The data folder. */
  folder: string;
  work: MacWork;
  hands: WorkHands;
  /** For a test: the program itself, without a look at the pins. */
  program?: (agent: AgentName) => Promise<string>;
}

/**
 * A coding agent in the bot's own Mac (W11). The vendor's own program does everything, unchanged: it was checked against its
 * pins here, it signs in by itself at the page of the vendor, and what it keeps for that never leaves that Mac. Nothing of
 * the sign-in on this Mac goes there (R-637, R-729).
 */
export class WorkAgent {
  readonly #p: AgentParts;
  /** The guest that has the program of each, and which version. */
  readonly #laid = new Map<AgentName, string>();

  constructor(p: AgentParts) {
    this.#p = p;
  }

  /** The page to sign in at, or the job of the agent. */
  async start(
    project: Project,
    agent: AgentName,
    { task, minutes }: { task: string; minutes?: number },
    ctx: ToolContext,
  ): Promise<SignInPage | WorkJob> {
    await this.#lay(project, agent, ctx);
    const page = await this.#signIn(project, agent, ctx);
    if (page !== null) return page;
    return this.#p.work.start(
      {
        ...{ runId: ctx.runId, project, kind: 'agent', agent, command: `${agent}: ${task}` },
        argv: [agent, ...VENDORS[agent].work],
        says: new TextEncoder().encode(task),
        ...(minutes === undefined ? {} : { minutes }),
      },
      ctx,
    );
  }

  async #lay(project: Project, agent: AgentName, ctx: ToolContext): Promise<void> {
    const { name, pins, notInstalled } = VENDORS[agent];
    const { attempt } = await this.#p.work.ready(project.space, ctx);
    const mark = `${attempt}:${pins.version}`;
    if (this.#laid.get(agent) === mark) return;
    ctx.progress(`Putting ${name} into the bot's Mac`);
    const checked = async (): Promise<string> => {
      const there = await checkInstalledFast({ dataDir: this.#p.folder, pins });
      if (!there.ready)
        throw new XinuError('unsupported', `${name} is not set up on this Mac yet`, { notYet: notInstalled });
      return programEntry(there.dir, thisPlatform(), pins);
    };
    const from = await (this.#p.program?.(agent) ?? checked());
    await this.#p.hands.program({ attempt, project: project.id, name: agent, from });
    this.#laid.set(agent, mark);
  }

  /** The program that waits for the owner at its page. */
  #waiting(agent: AgentName): WorkJob | null {
    const command = commandOf(agent, VENDORS[agent].login);
    return this.#p.work.rows.going().find((j) => j.kind === 'sign_in' && j.command === command) ?? null;
  }

  /** Null: somebody is signed in there. */
  async #signIn(project: Project, agent: AgentName, ctx: ToolContext): Promise<SignInPage | null> {
    const { work } = this.#p;
    const { name, status, login, isIn, pageIn: pageOf } = VENDORS[agent];
    const ask = (argv: string[], minutes: number, hears = false): Promise<WorkJob> =>
      work.start(
        {
          ...{ runId: ctx.runId, project, kind: 'sign_in', agent, minutes, hears },
          ...{ command: commandOf(agent, argv), argv: [agent, ...argv] },
        },
        ctx,
      );
    const there = this.#waiting(agent);
    if (there === null) {
      const look = await ask(status, 1);
      const end = await work.hold(look.id, QUICK_MS, ctx);
      if (end?.state === 'over' && end.endedBy === 'exit') {
        const { text } = await work.output(end, { from: 0, most: MOST_OUTPUT });
        if (isIn(end.exitCode, text)) return null;
      }
    }
    const waits = there ?? (await ask(login, SIGN_IN_MINUTES, agent === 'claude'));
    for (let waited = 0; waited < QUICK_MS; waited += POLL_MS) {
      const now = await work.hold(waits.id, POLL_MS, ctx);
      ctx.signal.throwIfAborted();
      if (now === null || now.endedAt !== null) break;
      const page = pageOf((await work.output(now, { from: 0, most: 16_384 })).text);
      if (page !== null) return page;
    }
    await work.stop(waits.id);
    throw new XinuError('provider_auth', `${name} did not name a page to sign in at. Try again in a while`);
  }

  /** The page at which the program of Claude waits for the owner. */
  async page(): Promise<string> {
    const waits = this.#waiting('claude');
    const said = waits === null ? null : await this.#p.work.output(waits, { from: 0, most: 16_384 });
    const page = said === null ? null : VENDORS.claude.pageIn(said.text);
    if (page === null) throw nobodyWaits();
    return page.page;
  }
  /**
   * What the page of Claude showed goes from the owner's device to the program that waits for it. It is kept nowhere: the
   * program alone can do anything with it, and signs in by itself. It comes back once somebody is signed in.
   */
  async code(value: string, g: Going): Promise<void> {
    const { work } = this.#p;
    const waits = this.#waiting('claude');
    if (waits === null) throw nobodyWaits();
    const given = value.trim();
    if (!CODE.test(given))
      throw new XinuError('invalid_argument', 'this is not the whole code: it has a # in the middle', {
        field: 'value',
      });
    const { bytes: from } = await work.output(waits, { most: 0 });
    await work.tell(waits, `${given}\n`);
    for (let waited = 0; waited < QUICK_MS; waited += POLL_MS) {
      const now = await work.hold(waits.id, POLL_MS, g);
      g.signal.throwIfAborted();
      if (now === null || now.endedAt !== null) {
        if (now?.exitCode === 0) return;
        throw new XinuError('provider_auth', 'Claude let nobody in. Ask the bot to begin it again');
      }
      const { text } = await work.output(now, { from, most: 16_384 });
      if (/paste code|full code/i.test(text))
        throw new XinuError(
          'invalid_argument',
          'that code did not fit. Copy all of it from the page once more',
          { field: 'value' },
        );
    }
    throw new XinuError('timeout', 'Claude Code has not answered to the code. Try again in a while');
  }
  /** The owner does not want it now. */
  async leave(): Promise<void> {
    const waits = this.#waiting('claude');
    if (waits !== null) await this.#p.work.stop(waits.id);
  }
}

const nobodyWaits = (): XinuError =>
  new XinuError('conflict', 'no sign-in waits for a code any more. Ask the bot to begin it again');
const commandOf = (agent: AgentName, argv: readonly string[]): string => `${agent} ${argv.join(' ')}`;

/** Only a page of the vendor's own is handed on, whatever the program says. */
export function pageIn(said: string): SignInPage | null {
  const code = USER_CODE.exec(said)?.[0];
  const page = (said.match(/https:\/\/[^\s"'<>]+/g) ?? []).find((x) => {
    const host = URL.canParse(x) ? hostOf(new URL(x).hostname) : null;
    return host !== null && (AGENT_HOSTS.codex as readonly string[]).includes(host);
  });
  return code === undefined || page === undefined ? null : { page, code };
}
