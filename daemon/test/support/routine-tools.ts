import { setAutomationGate } from '../../src/engine/registry.ts';
import { NO_LABELS } from './temp-store.ts';

/** The tools named by the plan of the routine under test. Without a plan it has no tools. */
export function routineTools(...tools: string[]): void {
  setAutomationGate(() => null, {
    work: () => ({ tools, perRunMicro: 0, model: 'background', models: [], labels: NO_LABELS }),
  });
}
