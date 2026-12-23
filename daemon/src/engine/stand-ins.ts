import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { type AuditSink, STUB } from '../ports.ts';
import type { DispatchGate } from '../policy/types.ts';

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

/** Keeps nothing, and says so, so that nothing is dispatched on its word. */
class RefuseAllAudit implements AuditSink {
  readonly [STUB] = true;

  append(): never {
    throw new XinuError('unsupported', 'there is no audit log in this build');
  }
}

/**
 * What the engine needs of parts that are not built yet, so that a development daemon starts: the policy engine and the
 * audit log (L06). Each refuses, and a release build refuses to start with any of them. The
 * lane that brings the real part takes its line out here; the last one deletes this file.
 */
export const standIns: DaemonModule = {
  name: 'stand-ins',
  core: true,
  requires: [],
  wire(h) {
    h.provide('gate', new RefuseAllGate());
    h.provide('audit', new RefuseAllAudit());
  },
};
