import type { HelperParams, HelperResults, Labels } from '@xinu/proto';
import type { Computers } from '../computers/index.ts';
import type { ResourceLeases } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { Hands, type HandsParts } from '../desk/hands.ts';
import { hostPressReader } from '../desk/presses.ts';
import type { DeskMethod, NodeDesks } from '../nodes/ports.ts';
import type { Clock } from '../ports.ts';
import { type ComputerToolParts, computerTool } from '../tools/computer/computer.ts';
import type { Operation, Tool } from '../tools/types.ts';
import type { Loan, Loans } from './loans.ts';
import { LentSource } from './source.ts';
import { calledMac } from './words.ts';

// The one place where this lane meets the hands of a bot (`desk/hands.ts` and `tools/computer`, R-681). They judge, read
// and ask in a lent Mac just as they do in the bot's own one.

/** What a bot does in a Mac, whichever it is. */
export const STEPS = ['see', 'programs', 'open', 'act'] as const;

export interface LentHandsParts {
  clock: Clock;
  loans: Loans;
  source: LentSource;
  desks: () => NodeDesks;
  computers: () => Computers | null;
  tool: Pick<ComputerToolParts, 'reads' | 'workspace' | 'guard' | 'store'>;
}

/** The parts of the tool that do not change with the Mac. In `wire`. */
export const toolParts = (h: Host): LentHandsParts['tool'] => ({
  store: () => h.store,
  reads: hostPressReader(h),
  workspace: () => h.port('workspace'),
  guard: () => h.port('pathGuard'),
});

export const labelsOfLent = (mac: string, space: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: [`computer:${mac}`] },
});

/** The hands in one Mac for one loan, and the tool that moves them. They end with it. */
export class LentHands {
  readonly #p: LentHandsParts;
  readonly #of = new Map<number, { hands: Hands; tool: Tool }>();
  /** What a call looks like, before anything is lent. */
  readonly operations: Readonly<Record<string, Operation>>;

  constructor(p: LentHandsParts) {
    this.#p = p;
    const none = new Hands({ ...partsOf(p, null), node: { ...unlent } });
    this.operations = computerTool({ hands: none, ...p.tool }).operations;
  }

  toolFor(loan: Loan): Tool {
    return this.#made(loan).tool;
  }
  #made(loan: Loan): { hands: Hands; tool: Tool } {
    const there = this.#of.get(loan.id);
    if (there !== undefined) return there;
    const { mac, space } = loan;
    const hands = new Hands({ ...partsOf(this.#p, loan), node: nodeOf(this.#p, loan) });
    const tool = computerTool({
      ...{ hands, ...this.#p.tool },
      machine: { id: mac.id, called: calledMac(mac.name), labels: () => labelsOfLent(mac.id, space) },
    });
    const made = { hands, tool };
    this.#of.set(loan.id, made);
    return made;
  }

  /** The bot is at work there. The one program that the owner has just lent is not asked about once more. */
  async begin(loan: Loan, who: Parameters<Hands['ready']>[0]): Promise<void> {
    if (loan.wish.see === null) return;
    const { hands } = this.#made(loan);
    await hands.ready(who);
    if (loan.app !== null) hands.allow(loan.runId, loan.app.id);
  }
  ended(loan: Loan): void {
    this.#of.delete(loan.id);
  }
}

const notLent = (): XinuError => new XinuError('conflict', 'no Mac is lent for this work: `lend` one first');
const refuses = (): Promise<never> => Promise.reject(notLent());
const unlent: HandsParts['node'] = {
  sight: refuses,
  programs: refuses,
  launch: refuses,
  act: refuses,
  releaseAll: refuses,
};

function partsOf(p: LentHandsParts, loan: Loan | null): Omit<HandsParts, 'node'> {
  const { clock, loans, source, computers } = p;
  const isOn = (): boolean => loan !== null && loans.isOn(loan);
  // The loan itself says how long the bot keeps that Mac, and ends with the run. So this only tells the hands that they hold it.
  const lease: Pick<ResourceLeases, 'acquire' | 'touch' | 'release'> = {
    acquire: ({ kind, runId, resource, ttlMs }) => ({
      ...{ id: `lent-${loan?.id ?? 0}`, kind, resource, pinned: false, expiresAt: clock.now() + ttlMs },
      ...(runId === undefined ? {} : { runId }),
    }),
    touch: () => undefined,
    release: () => undefined,
  };
  return {
    ...{ clock, computers, leases: () => lease as ResourceLeases },
    life: () => ({ hold: () => () => undefined }),
    source: () => ({
      list: () => (loan !== null && isOn() ? [source.infoOf(loan)] : []),
      attempt: loan !== null && isOn() ? loan.id : null,
      worked: () => undefined,
      start: refuses,
      subscribe: (...args) => source.subscribe(...args),
    }),
  };
}

const SAYS: Partial<Record<XinuError['code'], string>> = {
  unsupported: 'that Mac does not do this',
  permission_missing:
    'at that Mac this is turned off, or macOS does not allow it: the owner turns it on there',
  policy_blocked:
    'this is not lent: another program, one that holds passwords or the settings of Xinu Bot, or a field for a password',
  invalid_argument: 'that Mac does not know what this asks for',
  not_found: 'there is no such thing on that Mac',
  conflict: 'something else lies there now, or it cannot be done now',
  stale_control: 'somebody was at that Mac meanwhile',
  timeout: 'that Mac did not answer in time',
  outcome_unknown: 'nobody knows whether that Mac has done this',
  node_offline: 'that Mac is not there now',
};
/** Of a refusal only its code counts, as nothing that a Mac says is a word of ours. */
export async function askMac<M extends DeskMethod>(
  desks: NodeDesks,
  ...call: Parameters<typeof desks.call<M>>
): Promise<HelperResults[M]> {
  try {
    return await desks.call<M>(...call);
  } catch (e) {
    const code = e instanceof XinuError ? e.code : 'tool_failed';
    const words = SAYS[code];
    throw words === undefined
      ? new XinuError('tool_failed', 'that Mac could not do this')
      : new XinuError(code, words);
  }
}

/** The lent Mac as the hands meet it. While somebody is at it everything waits, and afterwards the bot looks again first. */
function nodeOf(p: LentHandsParts, loan: Loan): HandsParts['node'] {
  const { loans, desks } = p;
  const { id: lend, mac } = loan;
  /** In which turn the bot has looked last. */
  let seen: number | null = null;
  const ask = <M extends DeskMethod>(m: M, params: HelperParams[M]): Promise<HelperResults[M]> =>
    askMac(desks(), mac.id, 'desk', m, params);
  /** What was read while nobody was there. */
  const reads = async <T>(read: () => Promise<T>): Promise<T> => {
    for (;;) {
      await loans.free(loan);
      const { turn } = loan;
      const isSame = (): boolean => loan.turn === turn && loan.heldAt === null && loans.isOn(loan);
      try {
        const value = await read();
        if (isSame()) return value;
      } catch (e) {
        if (isSame()) throw e;
      }
    }
  };
  return {
    sight: (_, gen, confirm) =>
      reads(async () => {
        const { turn } = loan;
        if (confirm !== undefined) {
          if (seen !== turn) throw new XinuError('conflict', 'somebody was at that Mac meanwhile');
          return ask('node.desk_sight', { lend, gen, confirm });
        }
        const sight = await ask('node.desk_sight', { lend, gen });
        seen = turn;
        return sight;
      }),
    programs: (_, gen) => reads(async () => (await ask('node.desk_programs', { lend, gen })).programs),
    async launch(_, gen, program) {
      await loans.free(loan);
      await ask('node.desk_launch', { lend, gen, program });
    },
    async releaseAll() {
      if (loans.isOn(loan) && seen === loan.turn && loan.heldAt === null)
        await ask('node.desk_release', { lend });
    },
    async act(_, gen, step) {
      await loans.free(loan);
      if (seen !== loan.turn) throw new XinuError('stale_control', 'somebody was at that Mac meanwhile');
      return ask('node.desk_act', { lend, gen, ...step });
    },
  };
}
