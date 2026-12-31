/** Who can read the place that an effect writes to, as its connector read it (R-269). */
export interface StoreAccess {
  /** The place, in words that the owner knows it by. */
  ref: string;
  /** The same place for code, where two can be called alike: a sheet names it by this, and never by its words. */
  place?: string;
  access: 'only_owner' | 'shared' | 'unknown';
  /** Of the list of those who have access, not of the content. */
  version: string;
  /** Who they are beside the owner, where the connector says it: of a calendar. */
  readers?: string[];
}

/** What code states of an effect outside. It counts only for the operations in `free-list.ts`, never for a server's. */
export interface EffectFacts {
  /** Whom it touches. None stated is `others`. */
  reach?: 'own' | 'others' | 'money';
  /** The tool keeps what it takes to put everything back, before it changes anything: contents, or both places. */
  keepsEarlier?: boolean;
  /**
   * Rows go from a sheet at a service, or change places there, or a command runs a script from outside. The owner sees
   * which each time, whatever else is allowed.
   */
  asksEachTime?: true;
  /** It writes a plain document, which no program runs (R-155). */
  plain?: boolean;
  /** Of a file it writes or moves. `itself`: something starts it unasked. `later`: somebody runs it. Missing: it is read. */
  starts?: 'itself' | 'later';
  /** Set by the policy engine alone, from the registered reader. What a tool states here is dropped. */
  store?: StoreAccess;
}
