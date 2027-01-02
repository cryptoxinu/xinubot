/**
 * The whole daemon with several Claude plans of one owner (R-148): each has a folder of its own, a signed entry of its own
 * that names it alone, and somebody else signed in. The program is a {@link PlanProbe} that answers by the folder it is
 * started with, so that a test sees which account was asked. Nothing stands in for what decides: who may take over is
 * read from the signed entries, the word on the bill and the limits that ship.
 */
import { basename, dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject, ModelAccounts, ModelDoorsAnswer, ModelSignIn } from '@xinu/proto';
import { Breakers } from '../../src/models/breakers.ts';
import type { ContextPolicy } from '../../src/models/types.ts';
import { rememberAccount } from '../../src/runtime/claude-plan/billing.ts';
import { planHolds } from '../../src/runtime/claude-plan/holds.ts';
import { claudePlanModule } from '../../src/runtime/claude-plan/module.ts';
import type { SdkMessage, TransportOptions } from '../../src/runtime/claude-plan/transport.ts';
import { contextPolicy } from '../../src/runtime/provider-check.ts';
import { NONE } from '../../src/tools/labels.ts';
import type { Tool } from '../../src/tools/types.ts';
import { claudeProgram } from './claude-program.ts';
import { signed } from './engine-start.ts';
import { PlanProbe, type Step, resultOk } from './plan-daemon.ts';
import type { Turn } from './scripted-provider/script.ts';
import { type SignIn, accountId } from './sign-in.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const HOUR = 3_600_000;
export const MINUTE = 60_000;
export const PERSONAL = accountId('');
export const BACKUP = accountId('B');
export const SPARE = accountId('C');
export const LABELS = {
  [PERSONAL]: 'Claude Personal',
  [BACKUP]: 'Claude Backup',
  [SPARE]: 'Claude Spare',
};
const SLUGS: Readonly<Record<string, string>> = {
  ...{ [PERSONAL]: 'fake', [BACKUP]: 'claude-backup', [SPARE]: 'claude-spare' },
};
export const slugOf = (account: string): string => SLUGS[account] ?? '';
const asKey = (id: string, model: string): Omit<SignIn, 'baseUrl' | 'keyName'> => ({
  ...{ id, label: LABELS[accountId(id)] ?? '', slug: slugOf(accountId(id)), wire: 'openai' },
  ...{ model, role: 'primary' },
});

/** The program says that the limit of the account is reached, and when it is full again. */
export const limitFrames = (resetsAt: number): SdkMessage[] => [
  { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } },
  resultOk(),
];
export const limited =
  (ms = HOUR): Step =>
  () =>
    Promise.resolve(limitFrames(Date.now() + ms));
/** With which account a child was started, by the folder that it was given. */
export const accountOf = (o: TransportOptions): string => basename(o.env['CLAUDE_CONFIG_DIR'] ?? '');

export interface PlanAccounts extends WholeDaemon {
  probe: PlanProbe;
  /** The accounts whose program was started, in their order. */
  asked(): string[];
  /** The folder that belongs to an account. */
  folderOf(account: string): string;
  /** The account is at its limit until then. */
  fills(account: string, until: number): void;
  /** The company does not accept its sign-in any more, and then it does again. */
  loses(account: string): void;
  finds(account: string): void;
  /** What an ordinary talk in the space Personal holds. */
  policy: ContextPolicy;
}

/** What the signed entry of a plan says. Without `o` the space Personal may use it, and nothing is paid beside it. */
export function allows(
  d: WholeDaemon,
  account: string,
  o: { mayUse?: boolean; overage?: boolean; model?: string } = {},
): void {
  const { mayUse = true, overage = false, model = 'main' } = o;
  const slug = slugOf(account);
  const [entry] = d.rows('SELECT created_at FROM policy_items WHERE key = ?', `personal/${slug}`);
  const value: JsonObject = {
    ...{ slug, kind: 'model', dataClasses: ['public', 'personal'], trains: 'no' },
    ...{ models: [{ model, role: 'primary' }], profiles: { [account]: mayUse } },
    billing: { plan: true, overage, account },
  };
  // The entry that was signed first names the model that answers first, so signing it anew keeps its place.
  const at = Number(entry?.['created_at']);
  d.store.tx((tx) => signed(tx, { kind: 'provider_entry', key: `personal/${slug}`, value, at, version: 2 }));
}

/**
 * `steps`: what each account answers, one after the other; the last repeats. An account without any is there all the same,
 * and fails the test when it is asked. `keys`: sign-ins that are paid by use, and `native` what their models say.
 */
export async function planAccounts(
  t: TestContext,
  steps: Readonly<Record<string, Step[]>>,
  o: {
    accounts?: readonly string[];
    keys?: Omit<SignIn, 'baseUrl' | 'keyName'>[];
    native?: Turn[];
    tools?: Tool[];
    /** The one program account behind every folder: the owner signed in twice with the same one. */
    isOne?: true;
    /** The one model of each plan, or that of each account. Automatic takes only one of a family that it knows. */
    model?: string | Readonly<Record<string, string>>;
    /** So long a program may take until it is there. */
    startupMs?: number;
  } = {},
): Promise<PlanAccounts> {
  const {
    accounts = [PERSONAL, BACKUP],
    keys = [],
    native = [],
    tools,
    model: given = 'main',
    startupMs,
  } = o;
  const modelAt = (account: string): string =>
    typeof given === 'string' ? given : (given[account] ?? 'main');
  const turn = new Map<string, number>();
  const whoIs = (account: string) => ({
    email: o.isOne === true ? 'owner@example.test' : `${slugOf(account)}@example.test`,
    organization: 'Acme',
  });
  const probe = new PlanProbe([
    (options, user) => {
      const account = accountOf(options);
      const n = turn.get(account) ?? 0;
      turn.set(account, n + 1);
      const step = steps[account]?.[n] ?? steps[account]?.at(-1);
      if (step === undefined) throw new Error(`${LABELS[account] ?? account} was asked`);
      return step(options, user);
    },
  ]);
  probe.whoAt = (options) => whoIs(accountOf(options));
  let logins = '';
  const more = accounts.filter((id) => id !== PERSONAL);
  const d = await wholeDaemon(t, native, {
    signIns: [...more.map((account) => asKey(account === BACKUP ? 'B' : 'C', modelAt(account))), ...keys],
    ...(tools === undefined ? {} : { tools }),
    // The first account is a key until its row says otherwise, and the list that was read with that key still counts.
    ...(modelAt(PERSONAL) === 'main' ? {} : { alsoLists: modelAt(PERSONAL) }),
    swap: (m, root) => {
      if (m.name !== 'claude-plan') return m;
      logins = join(root, 'claude', 'logins');
      // The folder of the daemon is not there yet, so the program stands beside it.
      return claudePlanModule({
        ...{ transport: probe, loginRoot: logins, executable: claudeProgram(dirname(root)) },
        workDir: (thread) => join(root, 'claude', 'work', thread),
        ...(startupMs === undefined ? {} : { startupMs }),
      });
    },
  });
  for (const account of accounts) {
    const id = modelAt(account);
    const model = { id, contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] };
    const provider = { slug: slugOf(account), kind: 'plan_login', runtime: 'claude', models: [model] };
    d.store.tx((tx) => {
      rememberAccount(tx, account, whoIs(account), 0);
      tx.prepare('UPDATE accounts SET label = ?, config = ? WHERE id = ?').run([
        ...[LABELS[account] ?? '', JSON.stringify({ provider }), account],
      ]);
    });
    allows(d, account, { model: id });
  }
  await d.host.need('bots');
  const holds = planHolds({
    ...{ breakers: new Breakers(() => d.store, d.host.clock), store: () => d.store },
    ...{ clock: d.host.clock, runtime: 'claude' },
  });
  const at = (account: string) => ({ provider: slugOf(account), profile: account });
  return {
    ...{ ...d, probe, policy: contextPolicy(NONE, 'personal') },
    asked: () => probe.sessions.map((s) => accountOf(s.opts)),
    folderOf: (account) => join(logins, account),
    fills: (account, until) => holds.limit(at(account), until),
    loses: (account) => holds.signInLost(at(account), 'refused'),
    finds: (account) => void holds.signInOk(at(account)),
  };
}

/** The owner's tap on Manual or Automatic for their accounts. */
export const switching = (d: WholeDaemon, mode: 'manual' | 'automatic'): Promise<JsonObject> =>
  d.phone.change('POST', '/models/automatic', { switching: mode });
/** The owner puts this account first. */
export const useFirst = (d: WholeDaemon, account: string): Promise<JsonObject> =>
  d.phone.change('POST', '/models/automatic', { firstAccount: account });
export async function accountsPage(
  d: WholeDaemon,
): Promise<{ accounts: ModelAccounts; of: (account: string) => ModelSignIn }> {
  const page = (await d.phone.call('GET', '/models/doors')) as unknown as ModelDoorsAnswer;
  if (page.accounts === undefined) throw new Error('the page says nothing of the accounts');
  return {
    accounts: page.accounts,
    of: (account) => {
      const found = page.signIns.find((s) => s.id === account);
      if (found === undefined) throw new Error(`${account} is not on the page`);
      return found;
    },
  };
}
export const stateOf = (d: WholeDaemon, run: string): string =>
  String(d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state']);
/** What the daemon itself has said in a run, without a model. */
export const toldIn = (d: WholeDaemon, run: string): string =>
  d
    .rows("SELECT blocks FROM messages WHERE role = 'system' AND run_id = ? ORDER BY n", run)
    .map((m) => String(m['blocks']))
    .join('\n');
