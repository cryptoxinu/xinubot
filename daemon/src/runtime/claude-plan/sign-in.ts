/**
 * The owner's sign-in at the Claude plan (R-579). The vendor's own program does it, unchanged, in the folder of that
 * sign-in: this starts it, hands on the page that it names, and gives it the code that the page showed. What the program
 * keeps for it is never read, and nothing it says is written down.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import type { Json } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { sentence } from '../../host.ts';
import type { Logger } from '../../log.ts';
import type { PlanSignIn } from '../../models/plan-door.ts';
import type { Clock } from '../../ports.ts';
import type { PlanLogins } from '../plan-logins.ts';

/** So long the owner may take at the page. */
const WAITS_MS = 15 * 60_000;
/** So long the program may take to say who is there, or to end a sign-in. */
const QUICK_MS = 30_000;
/** So long it may take to end once it is told to. */
const END_MS = 3_000;
const FAREWELL: readonly string[] = ['auth', 'logout'];
/** It says a few lines. More than this is not kept. */
const MOST_TEXT = 64 * 1024;
/** Where the vendor lets people in. A page of anybody else is not handed on. */
const VENDOR = ['claude.ai', 'claude.com', 'anthropic.com'];
/** What the page shows: two parts with a # between them, and nothing that could be a second line for the program. */
export const CODE = /^[!-"$-~]{4,2000}#[!-"$-~]{4,2000}$/;

/** Who is signed in, as far as the program says. */
export interface Who {
  email?: string;
  /** When the sign-in is expected to end, as the program wrote it. */
  ends?: Json;
}
export interface SignInParts {
  logins: Pick<PlanLogins, 'begins' | 'folder'>;
  clock: Clock;
  log: () => Logger;
  /** The environment of the program for this folder. */
  env: (folder: string) => Record<string, string>;
  /** The program as it is installed now, or null. */
  installed: () => Promise<string | null>;
  /** The same, and puts it in place first when it is missing. */
  program: () => Promise<string>;
  /** Somebody is signed in from now on. `wasThere`: already before anybody was asked to. */
  signedIn: (profile: string, who: Who & { wasThere: boolean }) => void;
}

interface Running {
  write(text: string): void;
  /** Its exit code, or null for one that this ended or that never began. */
  ended: Promise<number | null>;
  end(): Promise<void>;
}
/** One try to sign in, from the tap to its end. */
interface Attempt {
  page: string | null;
  failed: string | null;
  isGivenUp: boolean;
  /** A code was given, and the program has said nothing to it. */
  isAsking: boolean;
  /** The code that was given last did not fit. */
  isRefused: boolean;
  run: Running | null;
  /** Its page is there, or it is over. */
  shown: PromiseWithResolvers<void>;
  /** The program said something to the code. */
  answered: PromiseWithResolvers<void>;
  over: Promise<void>;
}

export class ClaudeSignIn {
  readonly #o: SignInParts;
  readonly #tries = new Map<string, Attempt>();

  constructor(o: SignInParts) {
    this.#o = o;
  }

  /** How far a try is, or how it failed. Null: there is none. */
  state(profile: string): PlanSignIn | null {
    const a = this.#tries.get(profile);
    if (a === undefined) return null;
    if (a.failed !== null) return { step: 'failed', reason: a.failed };
    if (a.page === null || a.isAsking) return { step: 'waiting' };
    return {
      ...{ step: 'waiting', verificationUrl: a.page, takesCode: true },
      ...(a.isRefused ? { isRefused: true } : {}),
    };
  }

  /** Comes back when there is a page to open, or when it is over. One that waits already is gone on with. */
  async start(profile: string): Promise<void> {
    const there = this.#tries.get(profile);
    await (there === undefined || there.failed !== null ? this.#begin(profile) : there).shown.promise;
  }

  /** Gives the program the code of the page, and comes back when it has said something to it. */
  async code(profile: string, code: string): Promise<void> {
    const a = this.#tries.get(profile);
    if (a === undefined || a.run === null || a.page === null || a.isAsking)
      throw new XinuError('conflict', 'no sign-in waits for a code. Begin it again');
    const given = code.trim();
    if (!CODE.test(given))
      throw new XinuError('invalid_argument', 'this is not the whole code: it has a # in the middle', {
        field: 'code',
      });
    a.isAsking = true;
    a.isRefused = false;
    a.answered = Promise.withResolvers();
    a.run.write(`${given}\n`);
    await Promise.race([a.answered.promise, a.over]);
  }

  async cancel(profile: string): Promise<void> {
    const a = this.#tries.get(profile);
    if (a === undefined) return;
    a.isGivenUp = true;
    this.#tries.delete(profile);
    a.shown.resolve();
    await a.run?.end();
  }

  /**
   * The program ends the sign-in at the vendor, and takes away what it keeps outside of the folder. It is asked for each
   * folder that is there, and needed for that, so it is put in place first when it is missing.
   */
  async signOut(profile: string): Promise<void> {
    if (!existsSync(this.#o.logins.folder(profile))) return;
    const file = (await this.#o.installed()) ?? (await this.#o.program());
    const code = await this.#launch(file, profile, FAREWELL, QUICK_MS).ended;
    if (code !== 0) throw new XinuError('tool_failed', 'its program did not sign out');
  }

  async stop(): Promise<void> {
    await Promise.all([...this.#tries.keys()].map((profile) => this.cancel(profile)));
  }

  #begin(profile: string): Attempt {
    const a: Attempt = {
      ...{ page: null, failed: null, isGivenUp: false, run: null },
      ...{ isAsking: false, isRefused: false },
      ...{ shown: Promise.withResolvers(), answered: Promise.withResolvers(), over: Promise.resolve() },
    };
    this.#tries.set(profile, a);
    a.over = this.#go(profile, a)
      .catch((e: unknown) => {
        if (a.isGivenUp) return;
        a.failed = sentence(e);
        this.#o.log().error('claude_plan.sign_in', e, { account: profile });
      })
      .finally(() => {
        a.run = null;
        a.shown.resolve();
      });
    return a;
  }

  async #go(profile: string, a: Attempt): Promise<void> {
    const file = await this.#o.program();
    if (a.isGivenUp) return;
    // Somebody can be there already: the owner came back to a page of before, or this daemon ended too early.
    let who = await this.#who(file, profile);
    const wasThere = who !== null;
    if (who === null && !a.isGivenUp) {
      const isLate = await this.#login(file, profile, a);
      if (a.isGivenUp) return;
      who = await this.#who(file, profile);
      if (who === null)
        throw isLate
          ? new XinuError('timeout', 'nobody signed in at the page within 15 minutes')
          : new XinuError('provider_auth', 'Claude let nobody in on a plan');
    }
    if (a.isGivenUp || who === null) return;
    this.#o.signedIn(profile, { ...who, wasThere });
    this.#tries.delete(profile);
  }

  /** Whether the time ran out. */
  async #login(file: string, profile: string, a: Attempt): Promise<boolean> {
    let text = '';
    let isForeign = false;
    const run = this.#launch(file, profile, ['auth', 'login', '--claudeai'], WAITS_MS, (part, from) => {
      if (a.page !== null) {
        // It asks once more on stdout. A code that is not whole it refuses on stderr, and goes on waiting.
        if (!a.isAsking || (from === 'out' ? !/paste code/i.test(part) : /success/i.test(part))) return;
        a.isRefused = true;
        a.isAsking = false;
        // After anything else it ends, and its end says more.
        if (from === 'out' || /full code/i.test(part)) a.answered.resolve();
        return;
      }
      text = (text + part).slice(-MOST_TEXT);
      const page = pageIn(text);
      if (page === null || isForeign) return;
      isForeign = !isVendors(page);
      if (isForeign) return void run.end();
      a.page = page.href;
      a.shown.resolve();
    });
    a.run = run;
    const code = await run.ended;
    a.run = null;
    a.page = null;
    if (isForeign) throw new XinuError('unsupported', "its program named a page that is not Claude's");
    return code === null;
  }

  /** Null: nobody, or somebody who does not come with a plan. */
  async #who(file: string, profile: string): Promise<Who | null> {
    let text = '';
    await this.#launch(file, profile, ['auth', 'status'], QUICK_MS, (part, from) => {
      if (from === 'out') text = (text + part).slice(-MOST_TEXT);
    }).ended;
    return whoIn(text);
  }

  /** Runs the program for one sign-in. Whoever takes that sign-in away ends it first. */
  #launch(
    file: string,
    profile: string,
    args: readonly string[],
    ms: number,
    heard: (part: string, from: 'out' | 'err') => void = () => undefined,
  ): Running {
    const { logins, clock, env } = this.#o;
    const closed = Promise.withResolvers<number | null>();
    let child: ChildProcess | null = null;
    let isEnded = false;
    const end = async (): Promise<void> => {
      isEnded = true;
      child?.kill('SIGTERM');
      const hard = clock.setTimer(END_MS, () => child?.kill('SIGKILL'));
      await closed.promise;
      hard.cancel();
    };
    const over = logins.begins(profile, end, args === FAREWELL);
    const late = clock.setTimer(ms, () => void end());
    void closed.promise.then(() => {
      late.cancel();
      over();
    });
    try {
      const folder = logins.folder(profile);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const c = spawn(file, args, { cwd: folder, env: env(folder), stdio: 'pipe' });
      child = c;
      c.stdout.setEncoding('utf8').on('data', (part: string) => heard(part, 'out'));
      c.stderr.setEncoding('utf8').on('data', (part: string) => heard(part, 'err'));
      // It can end before it has read what it was given.
      c.stdin.on('error', () => undefined);
      c.on('error', () => closed.resolve(null));
      c.on('close', (code) => closed.resolve(isEnded ? null : code));
    } catch (e) {
      closed.resolve(null);
      throw e;
    }
    return { write: (text) => void child?.stdin?.write(text), ended: closed.promise, end };
  }
}

/** The first address in what the program said, once all of it is there. */
export function pageIn(text: string): URL | null {
  const [, found] = /(https:\/\/\S+)\s/.exec(text) ?? [];
  return found !== undefined && URL.canParse(found) ? new URL(found) : null;
}
export const isVendors = ({ hostname, username, port }: URL): boolean =>
  username === '' && port === '' && VENDOR.some((v) => hostname === v || hostname.endsWith(`.${v}`));

/** Null: nobody, or somebody who does not come with a plan. It throws when the program said something else. */
export function whoIn(text: string): Who | null {
  const said = objectIn(text);
  if (said === null) throw new XinuError('tool_failed', 'its program did not say who is signed in');
  if (said['loggedIn'] !== true || said['authMethod'] !== 'claude.ai') return null;
  const ends = said['loginExpiresAt'] ?? null;
  return {
    ...(typeof said['email'] === 'string' ? { email: said['email'] } : {}),
    ...(ends === null ? {} : { ends }),
  };
}
function objectIn(text: string): Record<string, Json> | null {
  try {
    const value = JSON.parse(text) as Json;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
  } catch {
    // It said something else, and the caller says so.
    return null;
  }
}
