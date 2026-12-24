import type { ToolRegistry } from './types.ts';

declare module '../host.ts' {
  interface PortMap {
    toolRegistry: ToolRegistry;
  }
}
