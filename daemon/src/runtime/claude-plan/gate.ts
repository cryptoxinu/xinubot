/**
 * The `canUseTool` name guard (R-147, rule 8). It allows only the tools on the expected list (which then run their
 * handler, where the executor applies policy); every other name is denied and stops the session as a bypass attempt.
 * Built-ins are also removed by `disallowedTools`, but a built-in that reappears under any name is caught here.
 */
import type { CanUseTool, PermissionResult } from './transport.ts';

export interface GateHost {
  /** The exact set of `mcp__xinu__*` names the tool server exposes. */
  expected: ReadonlySet<string>;
  /** Called when a tool outside the set is requested; the runtime stops the session. */
  onBypass(toolName: string): void;
}

export function toolGate(host: GateHost): CanUseTool {
  return (toolName: string): Promise<PermissionResult> => {
    if (host.expected.has(toolName)) {
      // Allowed to run; the handler, not this gate, applies policy through the one executor.
      return Promise.resolve({ behavior: 'allow' });
    }
    host.onBypass(toolName);
    return Promise.resolve({ behavior: 'deny', message: 'not a Xinu tool', interrupt: true });
  };
}
