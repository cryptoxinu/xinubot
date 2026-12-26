/** What the store needs from SQLite. One file implements it, so the binding can be changed in one place. */
export type SqlValue = string | number | null | Uint8Array;
export type SqlParams = readonly SqlValue[] | Readonly<Record<string, SqlValue>>;
export type Row = Record<string, SqlValue>;

export interface Statement {
  run(p?: SqlParams): { changes: number };
  get(p?: SqlParams): Row | undefined;
  all(p?: SqlParams): Row[];
}

/** Which part of the database a statement from outside the store may touch. */
export interface Access {
  /** `by`: the trigger that writes, when it is not the statement itself. */
  mayWrite: (table: string, column: string | null, by: string | null) => boolean;
  mayRead: (table: string) => boolean;
}

export interface SqlDriver {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): Statement;
  /** The same for SQL of another module: refused while it is prepared when `access` says no. */
  prepareFor(access: Access, sql: string): Statement;
  /** BEGIN IMMEDIATE. `fn` must be synchronous, and a call inside another one throws. */
  transaction<T>(fn: () => T): T;
  /** Inside a transaction: when `fn` throws, what it wrote is undone and the transaction goes on. */
  savepoint<T>(fn: () => T): T;
  /**
   * A consistent copy, made in steps of `pages`, while this connection goes on working. `goOn` is asked after each step;
   * on a no the copy ends with an error.
   */
  copyTo(path: string, pages: number, goOn?: () => boolean): Promise<void>;
}
