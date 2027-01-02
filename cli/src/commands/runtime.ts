import { setTimeout as wait } from 'node:timers/promises';
import type { ModelDoorsAnswer, ModelSignIn, ModelSignInAnswer, ModelSignInRequest } from '@xinu/proto';
import type { Client } from '../client.ts';
import { failed, usage } from '../failure.ts';
import { type Output, inputLines } from '../io.ts';

interface Program {
  runtime: string;
  step: 'not_installed' | 'installing' | 'ready' | 'failed';
  reason: string | null;
}
/** The plans, by the name of the program behind each: whose they are, and what the owner calls them. */
const PLANS: Readonly<Record<string, { vendor: string; name: string }>> = {
  claude: { vendor: 'claude', name: 'Claude' },
  antigravity: { vendor: 'google', name: 'Google' },
  codex: { vendor: 'openai', name: 'ChatGPT' },
};

const POLL_MS = 1_000;
/** As long as the slowest download, and longer than a sign-in waits. */
const POLL_MAX = 20 * 60;
const HOW = 'xinu runtime status, or xinu runtime <install|login|logout> <claude|codex|antigravity>';

/** The programs of the plans and the owner's sign-ins there, as the second way beside the apps (R-579). */
export async function runtime(client: Client, out: Output, action: string, which?: string): Promise<void> {
  if (action === 'status' && which === undefined) return status(client, out);
  const plan = which !== undefined && Object.hasOwn(PLANS, which) ? PLANS[which] : undefined;
  if (which === undefined || plan === undefined) throw usage(HOW);
  if (
    ['install', 'login', 'logout'].includes(action) &&
    !(await programs(client)).some((p) => p.runtime === which)
  )
    throw failed('this version has no program ' + which);
  if (action === 'install') return install(client, out, which);
  if (action === 'login') return login(client, out, which, plan);
  if (action === 'logout') return logout(client, out, plan);
  throw usage(HOW);
}

const programs = async (client: Client): Promise<Program[]> =>
  (await client.get<{ programs: Program[] }>('/runtime/status')).programs;

function programSaid({ runtime: name, step, reason }: Program): string {
  switch (step) {
    case 'ready':
      return `the ${name} program is installed`;
    case 'installing':
      return `the ${name} program is being installed`;
    case 'failed':
      return `the ${name} program could not be installed: ${reason ?? 'no reason was given'}`;
    case 'not_installed':
      return `the ${name} program is not installed; run xinu runtime install ${name}`;
  }
}

async function status(client: Client, out: Output): Promise<void> {
  const all = await programs(client);
  if (all.length === 0) out.say('this version has no program for a plan');
  for (const p of all) out.put({ program: p }, programSaid(p));
}

/** The installation goes on by itself, also when this command ends (LN-15). */
async function install(client: Client, out: Output, which: string): Promise<void> {
  let p: Program | undefined = await client.post<Program>(`/runtime/install/${which}`);
  if (p.step === 'installing') out.say(programSaid(p));
  for (let i = 0; i < POLL_MAX && p?.step === 'installing'; i++) {
    await wait(POLL_MS);
    p = (await programs(client)).find((x) => x.runtime === which);
  }
  if (p === undefined) throw failed(`there is no program ${which}`);
  if (p.step !== 'ready') throw failed(programSaid(p));
  out.put({ program: p }, programSaid(p));
}

const doorsOf = (client: Client): Promise<ModelDoorsAnswer> => client.get<ModelDoorsAnswer>('/models/doors');
const at = async (client: Client, { vendor }: { vendor: string }): Promise<ModelSignIn[]> =>
  (await doorsOf(client)).signIns.filter((s) => s.paid === 'plan' && s.vendor === vendor);
const isIn = ({ state }: ModelSignIn): boolean =>
  state === 'works' || state === 'limit' || state === 'paused';
const act = async (
  client: Client,
  { id }: ModelSignIn,
  what: ModelSignInRequest['act'],
  code?: string,
): Promise<ModelSignIn> =>
  (
    await client.change<ModelSignInAnswer>(`/models/sign-ins/${id}`, {
      act: what,
      ...(code === undefined ? {} : { code }),
    })
  ).signIn;

/** Shows the page of the company and hands on what it shows, until somebody is signed in there. */
async function login(
  client: Client,
  out: Output,
  which: string,
  plan: { vendor: string; name: string },
): Promise<void> {
  const there = await at(client, plan);
  const signed = there.find(isIn);
  if (signed !== undefined && there.every(isIn)) return said(out, signed);
  const begun =
    there.find((x) => !isIn(x)) ??
    (await client.change<ModelSignInAnswer>(`/models/doors/${which}-plan`)).signIn;
  let s = begun.state === 'waiting' ? begun : await act(client, begun, 'start');
  const lines = inputLines();
  let shown = '';
  for (let i = 0; i < POLL_MAX && (s.state === 'waiting' || s.state === 'getting_ready'); i++) {
    const words = stepOf(s);
    if (words !== shown) out.put({ signIn: s }, words);
    shown = words;
    if (s.state === 'waiting' && s.takesCode === true) {
      const line = await lines.next();
      if (line.done === true) throw failed('the code of the page did not come. Begin again');
      if (line.value.trim() !== '') s = await act(client, s, 'code', line.value.trim());
      // It is asked for once more, also when the words stay the same.
      shown = '';
      continue;
    }
    await wait(POLL_MS);
    s = (await at(client, plan)).find((x) => x.id === s.id) ?? s;
  }
  if (!isIn(s)) throw failed(`${plan.name}: ${s.text}`);
  said(out, s);
}
function said(out: Output, s: ModelSignIn): void {
  const spaces = s.spaces ?? [];
  const next = spaces.length === 0 ? '. Now say in the app, at this sign-in, what may use it' : '';
  out.put({ signIn: s }, `${s.label}: signed in${s.email === undefined ? '' : ` as ${s.email}`}${next}`);
}
function stepOf(s: ModelSignIn): string {
  if (s.verificationUrl === undefined) return s.text;
  const page = `Open this page on any device and sign in there:\n${s.verificationUrl}`;
  if (s.takesCode === true) return `${s.text}.\n${page}\nThen paste here the code that it shows:`;
  return s.userCode === undefined ? page : `${page}\nIt asks for this code: ${s.userCode}`;
}

async function logout(client: Client, out: Output, plan: { vendor: string; name: string }): Promise<void> {
  const [one, ...more] = (await at(client, plan)).filter((s) => s.state !== 'signed_out');
  if (one === undefined) throw failed(`nobody is signed in at ${plan.name}`);
  if (more.length > 0) throw failed(`there are several sign-ins at ${plan.name}. End one in the app`);
  const s = await act(client, one, 'sign_out');
  if (s.state !== 'signed_out') throw failed(`${plan.name}: ${s.text}`);
  // It can take longer than an answer. Nothing uses the plan any more, and the company hears of it behind that.
  out.put({ signIn: s }, `${s.label}: ${s.text}`);
}
