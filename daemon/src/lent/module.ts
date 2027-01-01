import type { NodeLentNow, RunStateChanged } from '@xinu/proto';
import { ACTIVE } from '../engine/rows.ts';
import type { DaemonModule, Host } from '../host.ts';
import { registerFacts, registerFloor, signature } from '../policy/index.ts';
import { LentHands, toolParts } from './hands.ts';
import { type Loan, Loans } from './loans.ts';
import { LENT } from './open.ts';
import { LENT_IDS, LENT_TOOL, LentSource, lentId } from './source.ts';
import { lentTool } from './tool.ts';
import { lentWords } from './words.ts';

/**
 * A further Mac of the owner's, lent to a bot for a piece of work that they have ordered (R-730): one program or the screen,
 * and commands in one folder. The Mac is reached through `nodes`, seen and taken through `computers`, and used with the
 * hands of L60b. `isOpen`: for a test.
 */
export function lentModule({ isOpen = LENT.open }: { isOpen?: boolean } = {}): DaemonModule {
  let loans: Loans | null = null;
  let unhook = (): void => undefined;
  return {
    name: 'lent',
    core: false,
    wants: ['nodes', 'computers', 'workspace', 'pathGuard', 'pictures'],
    requires: ['toolRegistry', 'roster'],
    wire(h) {
      if (isOpen) loans = wired(h);
    },
    work(h) {
      unhook();
      unhook = h.store.onCommit((events) => {
        for (const { type, payload } of events) {
          if (type === 'system.paused') loans?.close();
          if (type !== 'run.state') continue;
          const { runId, state } = payload as unknown as RunStateChanged;
          if (!ACTIVE.includes(state)) loans?.forget(runId);
        }
      });
      // What was lent when the daemon ended is not any more, and whoever waited there for the owner goes on.
      const computers = h.optional('computers');
      if (computers !== null)
        for (const id of h.store.readTx((r) => computers.written(r, LENT_IDS))) computers.gone(id);
      return Promise.resolve();
    },
    stop() {
      unhook();
      loans?.close();
      return Promise.resolve();
    },
  };
}

function wired(h: Host): Loans {
  const { clock } = h;
  const log = () => h.log;
  const computers = () => h.optional('computers');
  const source: LentSource = new LentSource({
    ...{ clock, log, loans: () => loans, desks: () => h.port('nodes').desks },
  });
  const loans: Loans = new Loans({
    ...{ clock, log, store: () => h.store, nodes: () => h.port('nodes') },
    changed: (loan) => source.changed(loan),
    ended(loan) {
      hands.ended(loan);
      source.ended(loan);
    },
    gone: (loan) => {
      if (loan.wish.see !== null) computers()?.gone(lentId(loan));
    },
    goesOn: (loan) => computers()?.helped(lentId(loan)),
  });
  const hands: LentHands = new LentHands({
    ...{ clock, loans, source, computers, tool: toolParts(h), desks: () => h.port('nodes').desks },
  });
  h.extend('computers', (c) => c.add(source));
  h.extend('nodes', (nodes) => {
    nodes.onChange((mac) => loans.look(mac));
    nodes.desks.hears({
      frame: (mac, p) => source.frame(mac, p),
      held: (mac, p) => loans.held(mac, p),
      over: (mac, p) => loans.over(mac, p),
      now: (mac) => nowOf(loans.on(mac)),
      async end(mac) {
        const loan = loans.on(mac);
        if (loan !== null) await loans.end(loan.runId, 'owner');
      },
    });
  });
  registerFacts(LENT_TOOL, '*', []);
  // One sheet for each new loan, in every mode. What this run had a yes for is no act outside any more, and asks nothing.
  registerFloor(LENT_TOOL, 'lend', null, (a) =>
    a.effect === 'external_effect' ? [signature('more_authority')] : [],
  );
  h.extend('toolRegistry', (r) =>
    r.register(
      lentTool({
        ...{ clock, loans, hands, store: () => h.store, nodes: () => h.port('nodes') },
        nameOf: (r, bot) => h.port('roster').find(r, bot)?.file?.name ?? bot,
      }),
    ),
  );
  return loans;
}

const nowOf = (loan: Loan | null): NodeLentNow | null =>
  loan === null
    ? null
    : {
        ...{
          what: lentWords(loan.wish, loan.app?.name ?? null)
            .join(' and ')
            .slice(0, 300),
        },
        ...{ work: loan.wish.work.slice(0, 300), bot: loan.botName.slice(0, 100) },
        ...{ since: loan.since, held: loan.heldAt !== null },
        ...(loan.wish.see === null ? {} : { computer: lentId(loan) }),
      };
