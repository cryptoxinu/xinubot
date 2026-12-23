import type { ErrorCode } from '@xinu/proto';
import type { Decision, DispatchGate, ProposedAction } from '../policy/types.ts';

/**
 * What the executor needs of the policy engine. L06 declares the port `policy` with a wider type in `policy/index.ts`:
 * when both are in one tree, this declaration goes and `Judge` stays.
 */
export interface Judge extends DispatchGate {
  /** Never rejects: whatever goes wrong is a block. */
  evaluate(p: ProposedAction): Promise<Decision>;
  /** What the caller hands the model for a block. */
  refusalCode(d: Decision): ErrorCode;
}

declare module '../host.ts' {
  interface PortMap {
    policy: Judge;
  }
}
