import { setTimeout as wait } from 'node:timers/promises';
import type { Client } from '../client.ts';
import { failed } from '../failure.ts';
import type { Output } from '../io.ts';

interface Status {
  runtime: string;
  version: string;
  ready: boolean;
  reason: string | null;
  installing: string | null;
  error: string | null;
}
interface Started {
  runtime: string;
  version: string;
  already: boolean;
  started: boolean;
  ready: boolean;
}
interface LoggedIn {
  runtime: string;
  provider: string;
  account: string;
  /** The installed program's full path, or null when it is not installed yet. */
  program: string | null;
  done: boolean;
  step: string;
  /** Of a sign-in that is finished on a page of the vendor: where it stands. */
  state?: string;
}
/** A program that stands behind a door of its own (L32). */
interface Program {
  runtime: string;
  step: 'not_installed' | 'installing' | 'ready' | 'failed';
  reason: string | null;
}

/** How often to poll `status` while an install runs, and for how long before giving up. */
const POLL_MS = 1_000;
const POLL_MAX = 20 * 60; // 20 minutes of one-second polls

/** `xinu runtime status`, `xinu runtime install <claude|codex>`, and `xinu runtime login <account>`: the vendors' programs,
 *  fetched and signed in on the owner's order. */
export async function runtime(client: Client, out: Output, action: string, which?: string): Promise<void> {
  if (action === 'status') {
    const s = await client.get<Status>('/runtime/status');
    const say = s.ready
      ? `the ${s.runtime} runtime ${s.version} is installed and loaded`
      : s.installing !== null
        ? `installing the ${s.runtime} runtime ${s.version}: ${s.installing}`
        : (s.reason ?? `the ${s.runtime} runtime is not ready`);
    const codex = await client.get<Program>('/runtime/status/codex');
    out.put({ runtime: s, codex }, `${say}\n${programSaid(codex)}`);
    return;
  }
  if (action === 'install') {
    if (which === 'codex') return installCodex(client, out);
    if (which !== undefined && which !== 'claude')
      throw failed(`the runtimes to install are "claude" and "codex", not "${which}"`);
    // The install answers at once; it runs in the background and we follow its progress through `status` (LN-15).
    const begun = await client.post<Started>('/runtime/install');
    if (begun.already) {
      out.put({ installed: begun }, `the ${begun.runtime} runtime ${begun.version} was already installed`);
      return;
    }
    let shown: string | null = null;
    for (let i = 0; i < POLL_MAX; i++) {
      await wait(POLL_MS);
      const s = await client.get<Status>('/runtime/status');
      if (s.ready) {
        out.put({ runtime: s }, `installed the ${s.runtime} runtime ${s.version}`);
        return;
      }
      if (s.error !== null) throw failed(`the ${s.runtime} runtime install failed: ${s.error}`);
      if (s.installing !== null && s.installing !== shown) {
        shown = s.installing;
        out.say(s.installing);
      }
    }
    throw failed(`the ${begun.runtime} runtime install did not finish in time; read \`xinu runtime status\``);
  }
  if (action === 'login') {
    if (which === undefined || which === '')
      throw failed('say which account: `xinu runtime login <account>`');
    // The account names the sign-in; the daemon makes its settings folder and hands back the exact, unmodified step to
    // run the vendor's own `/login` there, plus the installed program's full path. No token is read, copied or printed.
    const r = await client.post<LoggedIn>(`/runtime/login/${encodeURIComponent(which)}`);
    if (r.state !== undefined) return signedIn(client, out, which, r);
    const program = r.program === null ? '' : ` Its full path is ${r.program}.`;
    out.put({ login: r }, `${r.step}.${program}`);
    return;
  }
  throw failed(
    'say `xinu runtime status`, `xinu runtime install <claude|codex>`, or `xinu runtime login <account>`',
  );
}

function programSaid(p: Program): string {
  switch (p.step) {
    case 'ready':
      return `the ${p.runtime} program is installed`;
    case 'installing':
      return `the ${p.runtime} program is being installed`;
    case 'failed':
      return `the ${p.runtime} program could not be installed: ${p.reason ?? 'no reason'}`;
    case 'not_installed':
      return `the ${p.runtime} program is not installed; run \`xinu runtime install ${p.runtime}\``;
  }
}

async function installCodex(client: Client, out: Output): Promise<void> {
  let p = await client.post<Program>('/runtime/install/codex');
  if (p.step === 'installing') out.say(programSaid(p));
  for (let i = 0; i < POLL_MAX && p.step === 'installing'; i++) {
    await wait(POLL_MS);
    p = await client.get<Program>('/runtime/status/codex');
  }
  if (p.step !== 'ready') throw failed(programSaid(p));
  out.put({ runtime: p }, programSaid(p));
}

/** Shows the page and the code, and waits until the owner has typed it there. */
async function signedIn(client: Client, out: Output, account: string, first: LoggedIn): Promise<void> {
  let r = first;
  let shown: string | null = null;
  for (let i = 0; i < POLL_MAX && r.state === 'waiting'; i++) {
    if (r.step !== shown) out.say(r.step);
    shown = r.step;
    await wait(POLL_MS);
    r = await client.get<LoggedIn>(`/runtime/login/${encodeURIComponent(account)}`);
  }
  if (!r.done) throw failed(r.step);
  out.put({ login: r }, r.step);
}
