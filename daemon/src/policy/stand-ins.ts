import type { Labels } from '@xinu/proto';
import type { RunWorker } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { STUB } from '../ports.ts';
import type { LabelStore } from './types.ts';

/** Knows nothing of a thread, so it holds everything for read from outside and private. */
class WorstLabels implements LabelStore {
  readonly [STUB] = true;

  read(): { labels: Labels; sources: [] } {
    return { labels: { spaces: [], private: true, untrusted: true, privateSources: [] }, sources: [] };
  }
  add(): never {
    throw new XinuError('unsupported', 'there is no agent loop in this build');
  }
  startSession(): never {
    throw new XinuError('unsupported', 'there is no agent loop in this build');
  }
}

class NoWorker implements RunWorker {
  readonly [STUB] = true;

  execute(): Promise<{ state: 'failed'; reason: string }> {
    return Promise.resolve({ state: 'failed', reason: 'unsupported' });
  }
}

/**
 * What the policy engine and the run engine need of the agent loop (L05), so that a development daemon starts without
 * it. A release build refuses to start with them. L05 deletes this file.
 */
export const agentStandIns: DaemonModule = {
  name: 'agent-stand-ins',
  core: true,
  requires: [],
  wire(h) {
    h.provide('labels', new WorstLabels());
    h.provide('worker', new NoWorker());
  },
};
