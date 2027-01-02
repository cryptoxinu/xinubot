import type { RunState } from '@xinu/proto';
import { registerSystemJob } from '../engine/module.ts';
import { isPaused } from '../engine/rows.ts';
import type { DaemonModule, PortMap } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts, registerStoreAccess } from '../policy/index.ts';
import { registerNews } from '../runtime/linked-input.ts';
import type { EventRow, Store } from '../store/index.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { OWN_MAC, type OwnMacParts, ownMacTool } from '../tools/own-mac/own-mac.ts';
import { registerLinks } from '../web/address-record.ts';
import { WorkAgent, type AgentParts } from './work-agent.ts';
import { WorkHands } from './work-hands.ts';
import { WORK } from './work-open.ts';
import { mountOnce } from './work-routes.ts';
import { type ServersThere, WorkServers } from './work-servers.ts';
import { endedWords } from './work-words.ts';
import { LOST_NOTICE, MacWork } from './work.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { XinuError } from '../errors.ts';
import { findJob, SHUTDOWN_KEY } from './work-rows.ts';

declare module '../host.ts' {
  interface PortMap {
    /** Programs in the account for work of the bot's own Mac (L60c). */
    ownMacWork: MacWork;
    /** Runs the servers that came with plug-ins there (R-729). Not there before the switch. */
    macServers: ServersThere;
  }
}

export interface DeskWorkOptions {
  /** The data folder. */
  folder: string;
  /** For tests: the switch, how long a call holds, and the program of the agent. */
  isOpen?: boolean;
  holdMs?: OwnMacParts['holdMs'];
  program?: AgentParts['program'];
}

/** What bots do in their own Mac: run programs, build, try out the code of others and start a coding agent (L60c, L28b). */
export function deskWorkModule(o: DeskWorkOptions): DaemonModule {
  const isOpen = o.isOpen ?? WORK.open;
  let work: MacWork | null = null;

  function saw(events: readonly EventRow[]): void {
    for (const e of events) {
      if (e.type === 'system.paused') work?.pauseAll();
      if (e.type !== 'run.state') continue;
      const { runId, state } = e.payload as { runId: string; state: RunState };
      // One that ends well leaves its long jobs at work, and is told of them.
      if (state === 'cancelled') work?.stopRun(runId);
    }
  }

  return {
    name: 'desk-work',
    core: false,
    requires: ['helper', 'toolRegistry', 'linkedRuns', 'quotas'],
    wants: ['ownMac', 'fileParts', 'egressProxy', 'downloads', 'skills', 'systemKeys'],
    wire(h) {
      const store = (): Store => h.store;
      let files: FileParts | null = null;
      h.extend('fileParts', (p) => (files = p));
      const newId = idMaker(h.clock);
      const made = new MacWork({
        ...{ clock: h.clock, log: () => h.log, store, newId, life: () => h.port('ownMac') },
        ...{ helper: () => h.port('helper'), ways: () => h.optional('egressProxy') },
        tell: (t, runId, input) => h.port('linkedRuns').tell(t, runId, input),
        isPaused: () => h.optional('pauseSwitch')?.isHeld === true || store().readTx(isPaused),
      });
      work = made;
      h.provide('ownMacWork', made);
      const hands = new WorkHands({
        ...{ folder: o.folder, helper: () => h.port('helper'), log: () => h.log },
        allowance: () => h.optional('downloads'),
        room: () => h.port('quotas').assertRoom('files'),
      });
      if (isOpen)
        h.provide('macServers', new WorkServers({ clock: h.clock, log: () => h.log, work: made, hands }));
      const agent = new WorkAgent({
        ...{ folder: o.folder, work: made, hands },
        ...(o.program === undefined ? {} : { program: o.program }),
      });
      // Before the switch it is not even registered, so that Permissions and the check of its rows know nothing of it.
      const register = (r: Pick<PortMap['toolRegistry'], 'register'>): void =>
        r.register(
          ownMacTool({
            ...{
              isOpen: () => h.optional('ownMac') !== null,
              work: () => made,
              hands: () => hands,
              agent: () => agent,
              newId,
            },
            files: () => files ?? h.port('fileParts'),
            skills: () => h.optional('skills'),
            ...(o.holdMs === undefined ? {} : { holdMs: o.holdMs }),
          }),
        );
      if (isOpen) h.extend('toolRegistry', register);
      mountOnce({
        ...{ store, clock: h.clock, agent: () => agent, keys: () => h.optional('systemKeys') },
        notify: (threadId) => h.port('engine').notify(threadId),
      });
      registerFacts(OWN_MAC, '*', []);
      // What is put there stays in that Mac, which is nobody's but the bot's.
      registerStoreAccess(OWN_MAC, () =>
        Promise.resolve({ ref: 'own_mac', access: 'only_owner', version: '1' }),
      );
      // An address in what a program prints opens nothing, and nobody vouches for it.
      registerLinks(OWN_MAC, () => [], { opens: false });
      registerNews('mac_job', endedWords);
      onNoticeAction(LOST_NOTICE, (t, card, action) => {
        const id = card.kind === 'notice' ? card.body.other?.about : undefined;
        const job = id === undefined ? null : findJob(t, id);
        if (
          !isOpen ||
          action !== 'other' ||
          job?.state !== 'lost' ||
          job.threadId !== card.threadId ||
          job.runId !== card.runId
        )
          throw new XinuError('conflict', 'This job is no longer available. Open the project again.');
        // Start again is the owner's new order even though it follows the earlier run.
        t.prepare('DELETE FROM meta WHERE key = ?').run([SHUTDOWN_KEY]);
        h.port('linkedRuns').tell(t, job.runId, { kind: 'mac_job', jobId: job.id, restart: true });
        return 'final';
      });
      registerSystemJob('own_mac.upkeep', 'daily@04:25', () => {
        made.rows.tidy(h.clock.now());
        return Promise.resolve();
      });
    },
    work(h, t) {
      // After the commit, as a job that is stopped writes its own row.
      const undo = h.store.onCommit((events) => (t.live() ? queueMicrotask(() => saw(events)) : undefined));
      t.signal.addEventListener('abort', undo, { once: true });
      if (isOpen && h.optional('ownMac') !== null) work?.recover();
      return Promise.resolve();
    },
    stop() {
      work?.close();
      return Promise.resolve();
    },
  };
}
