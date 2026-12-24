import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { STUB } from '../ports.ts';
import type { DispatchGate } from '../policy/types.ts';
import type { RunWorker } from './types.ts';

/** Allows nothing. */
export class RefuseAllGate implements DispatchGate {
  readonly [STUB] = true;

  verifyAndConsume(): never {
    throw new XinuError('needs_approval', 'there is no policy engine in this build');
  }
  requestApproval(): Promise<never> {
    return Promise.reject(new XinuError('unsupported', 'there is no policy engine in this build'));
  }
}

class NoWorker implements RunWorker {
  readonly [STUB] = true;

  execute(): Promise<{ state: 'failed'; reason: string }> {
    return Promise.resolve({ state: 'failed', reason: 'unsupported' });
  }
}

/**
 * What the engine needs of parts that are not built yet, so that a development daemon starts: the policy engine (L06)
 * and the agent loop (L05). The audit log is in `dev/stand-ins.ts`, as pairing needs it too. Each refuses, and a release
 * build refuses to start with any of them. The lane that brings the real part takes its line out here; the last one
 * deletes this file.
 */
export const standIns: DaemonModule = {
  name: 'stand-ins',
  core: true,
  requires: [],
  wire(h) {
    h.provide('gate', new RefuseAllGate());
    h.provide('worker', new NoWorker());
  },
};
