/** Who can read the place that an effect writes to, as its connector read it (R-269). */
export interface StoreAccess {
  /** The place, in words that the owner knows it by. */
  ref: string;
  access: 'only_owner' | 'shared' | 'unknown';
  /** Of the list of those who have access, not of the content. */
  version: string;
}

/** What code states of an effect outside. It counts only for the operations in `free-list.ts`, never for a server's. */
export interface EffectFacts {
  /** Whom it touches. None stated is `others`. */
  reach?: 'own' | 'others' | 'money';
  /** The tool keeps the earlier state before it changes anything, so that it can be put back. */
  keepsEarlier?: boolean;
  /** Set by the policy engine alone, from the registered reader. What a tool states here is dropped. */
  store?: StoreAccess;
}
