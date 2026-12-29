import type {
  HelperMethod,
  HelperParams,
  HelperResults,
  NodeFileEntries,
  NodeFilePiece,
  NodeFolder,
  NodeLentNow,
} from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { HostSide, Seen } from '../house/ports.ts';
import type { Lending } from '../policy/node-items.ts';

/** A further Mac of the owner. It is a device of the kind `node`, and it can sign nothing. */
export interface NodeInfo {
  id: string;
  name: string;
  /** It is connected and has said what it can do. */
  online: boolean;
  lastSeenAt: number;
}

export interface Ask {
  signal?: AbortSignal;
}

/**
 * The files of a further Mac, in the folders that the owner has chosen on that Mac. Read only. It throws
 * `permission_missing` (that Mac does not do it), `policy_blocked` (the owner has not signed it) and `node_offline`, and
 * never takes the files of the server in their place. Names and contents are content from outside: whoever hands them to a
 * model marks them so, and nothing in them is an order.
 */
export interface NodeFiles {
  /** Those that the owner has let read files, also while they are away. */
  macs(r: Reader): NodeInfo[];
  folders(mac: string, o?: Ask): Promise<NodeFolder[]>;
  list(mac: string, p: HelperParams['node.file_list'], o?: Ask): Promise<NodeFileEntries>;
  find(mac: string, p: HelperParams['node.file_find'], o?: Ask): Promise<NodeFileEntries>;
  /** A piece of a file. `conflict`: it has changed since the piece before. */
  read(mac: string, p: HelperParams['node.file_read'], o?: Ask): Promise<NodeFilePiece>;
}

/** What is asked of a Mac that is lent. */
export type DeskMethod = Extract<HelperMethod, `node.desk_${string}` | `node.shell_${string}`>;
/** What such a Mac says without being asked. What it says of a loan that is over counts for nothing. */
export interface DeskEars {
  /** False: nobody looks through this capture any more. */
  frame(mac: string, p: HelperParams['node.desk_frame']): boolean;
  held(mac: string, p: HelperParams['node.desk_held']): void;
  over(mac: string, p: HelperParams['node.desk_over']): void;
  /** What goes on in that Mac now, for the page of the Macs. */
  now(mac: string): NodeLentNow | null;
  /** The owner ends it. */
  end(mac: string): Promise<void>;
}
/**
 * The programs, the screen and one folder of a further Mac, for a piece of work of the owner's (R-730). Which work that is,
 * `src/lent` says; here each call passes the three gates, and that Mac judges it once more.
 */
export interface NodeDesks {
  /** Whether this version lends anything (`lent/open.ts`). While it does not, `may` and `can` say no to all. */
  readonly isOpen: boolean;
  /** What the owner has signed. */
  may(r: Reader, mac: string): Record<Lending, boolean>;
  /** What is turned on at that Mac and can be done there now. */
  can(mac: string): Record<Lending, boolean>;
  call<M extends DeskMethod>(
    mac: string,
    what: Lending,
    m: M,
    p: HelperParams[M],
    o?: Ask,
  ): Promise<HelperResults[M]>;
  /** The end of a loan, which needs no permission: also when that was just taken back. Quiet when the Mac is away. */
  end(mac: string, lend: number): Promise<void>;
  /** In `wire`, once. */
  hears(ears: DeskEars): void;
}

/** A house in which a further Mac stands, as the owner has signed it. */
export interface SignedHome {
  /** The id of that Mac. */
  id: string;
  name: string;
  /** The network that is meant. */
  mark: string;
}

export interface Nodes {
  /** Whether the switch is on. While it is off nobody is in any list. */
  readonly isOpen: boolean;
  list(r: Reader): NodeInfo[];
  readonly files: NodeFiles;
  readonly desks: NodeDesks;
  /** In `wire`: such a Mac came or went, or may do something else by now. Never inside of a transaction. */
  onChange(fn: (deviceId: string) => void): void;
  /** The house that counts now for this Mac. Null: none, and nothing is asked of it. */
  houseOf(r: Reader, deviceId: string): SignedHome | null;
  /** What starts the program of the house on that Mac, over its line. The same one each time. */
  hostOf(deviceId: string): HostSide & { readonly seen: Seen };
  /** Throws unless one more of them may pair. `deviceId`: of one that is there already. */
  mayPair(r: Reader, deviceId: string | null): void;
}

declare module '../host.ts' {
  interface PortMap {
    nodes: Nodes;
  }
}
