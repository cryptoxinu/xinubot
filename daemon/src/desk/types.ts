import type { ErrorCode } from '@xinu/proto';

export type MacOp = 'create' | 'start';

export type CheckName =
  | 'version'
  | 'role'
  | 'licence'
  | 'count'
  | 'enabled'
  | 'memory'
  | 'room'
  | 'volume'
  | 'disk'
  | 'os'
  | 'link'
  | 'home'
  | 'shares';

/** `have` and `need` are words for the owner. `code` is there when the check failed. */
export interface MacCheck {
  name: CheckName;
  ok: boolean;
  have?: string;
  need?: string;
  code?: ErrorCode;
}
export interface MacPrecheck {
  ok: boolean;
  checks: MacCheck[];
}

/** `before_run` is taken once runs work in the guest (L60b). */
export type CopyName = 'setup' | 'before_run';

export interface MacSize {
  memoryMb: number;
  cpus: number;
  /** What its disk may grow to. */
  diskBytes: number;
}

/**
 * Where the guest's files lie (R-561). `data`: the setup made no volume for it, so in the data folder. `open`: on its own
 * volume. `closed`: there is one, and it is not open. `not_made`: there will be one, and no administrator has made it yet.
 */
export type MacPlace = 'data' | 'open' | 'closed' | 'not_made';

export interface MacDisk {
  /** What is free on the whole start disk, whoever uses it. */
  startDiskFree: number;
  /**
   * The guest's own volume. Null where its files lie in the data folder. `reserved`: what macOS keeps for it, with what it
   * holds already. `startDiskFree` is without it.
   */
  volume: { used: number; free: number; reserved?: number } | null;
  /** What the disk the guest works on holds now, with the blocks it shares with a copy. */
  liveHeld: number;
  /** How long its disk was made, for good. Without a guest, or from a Xinu Host that does not say it: the least. */
  length?: number;
  copies: readonly CopyName[];
}

/** As `xinu-vm` names them. The framework has no camera of its own: one would come over USB, or as a device that somebody made. */
export type ShareKind = 'folder' | 'clipboard' | 'sound' | 'microphone' | 'usb' | 'other';
