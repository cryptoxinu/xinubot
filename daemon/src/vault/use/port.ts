import type { VaultUseShown, VaultUseTarget, VaultWrap } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Action, Run } from '../../engine/types.ts';
import type { ToolResult } from '../../tools/types.ts';
import type { Giver } from './give.ts';
import type { Offered } from './offers.ts';
import type { ReadBy } from './read-now.ts';

/** What an action uses as it is now, by the part that has the tool. Null: it may not be used any more. */
export type WantedBy = (r: Reader, a: Action, target: VaultUseTarget) => Offered | null;

/** What the policy, the gateway and the executor know of a use of the vault. */
export interface VaultUsePort {
  isOpen(): boolean;
  /** In `wire`: another tool that uses items, whose target is a `VaultUseTarget`. */
  uses(tool: string, wanted: WantedBy): void;
  /** The way to a value, for the part that takes it to its place. */
  giver(): Giver;
  /** Whether this action uses something that the owner keeps. */
  isUse(a: Pick<Action, 'tool' | 'target'>): boolean;
  /** Before a card is drawn: Xinu Host makes the offer that the owner's device answers. Nothing for any other action. */
  beforeCard(actionId: string): Promise<void>;
  /** What the card shows. Null: there is no offer, so the use can only be refused. */
  shown(r: Reader, a: Pick<Action, 'id' | 'tool' | 'target'>): VaultUseShown | null;
  /** The owner has said yes, and their device sent the key. Throws when the use could not happen with it. */
  allowed(a: Pick<Action, 'id' | 'tool' | 'target'>, wrap: VaultWrap | undefined): void;
  /** A text right before it leaves for a model, with the value that this one was chosen to read (R-728). */
  fill(text: string, by: ReadBy): string;
  /** Whether a model has something of the vault in its memory in this chat, that it may read. */
  isRead(thread: string): boolean;
  /** Whether the work of this run may have been given a value, and still goes on. */
  holds(run: Pick<Run, 'id' | 'rootId'>): boolean;
  /** The same content without any value that this work was given. What cannot be looked at is held back. */
  scrub(run: Pick<Run, 'id' | 'rootId'>, content: ToolResult['content']): Promise<ToolResult['content']>;
}

/** The codes of the owner that a lookup can have typed at their own site (L89e). It never has a value. */
export interface VaultCodesPort {
  /** Those of these items that this run may have typed at this site. Empty while the switch is closed. */
  at(r: Reader, runId: string, origin: string, among: readonly string[]): { item: string; title: string }[];
  /** Whether one was typed in this tab, so that its page can show it. */
  isIn(runId: string, tab: string): boolean;
}

declare module '../../host.ts' {
  interface PortMap {
    vaultUse: VaultUsePort;
    vaultCodes: VaultCodesPort;
  }
}
