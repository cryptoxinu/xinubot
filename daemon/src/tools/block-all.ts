import type { ErrorCode } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import type { Decision } from '../policy/types.ts';
import { STUB } from '../ports.ts';
import type { Judge } from './policy-port.ts';

/** Allows nothing and can ask nobody. */
export class BlockAllPolicy implements Judge {
  readonly [STUB] = true;

  evaluate(): Promise<Decision> {
    const rules: Decision['rules'] = [{ step: 1, ruleId: 'hard.no_policy' }];
    return Promise.resolve({ answer: 'block', floor: true, rules, covers: [], earlier: [], choices: [] });
  }
  refusalCode(): ErrorCode {
    return 'policy_blocked';
  }
  verifyAndConsume(): never {
    throw new XinuError('needs_approval', 'there is no policy engine in this build');
  }
  requestApproval(): Promise<never> {
    return Promise.reject(new XinuError('unsupported', 'there is no policy engine in this build'));
  }
}

/** Stands for the policy engine until L06 brings it and takes this out. A release build refuses to start with it. */
export const blockAll: DaemonModule = {
  name: 'policy-stand-in',
  core: true,
  requires: [],
  wire(h) {
    h.provide('policy', new BlockAllPolicy());
  },
};
