/** What a workflow says of a commit. `waits`: for somebody who has to approve it. */
export interface Run {
  id: number;
  state: 'running' | 'waits' | 'green' | 'red';
  url: string;
  /** The jobs that failed. */
  failed: string[];
}
/** The workflows that a commit has to pass before it gets its tag. */
export const NEEDED = ['ci', 'mac'] as const;
export type Checks = Partial<Record<string, Run>>;

export interface Pull {
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  /** Its last commit. */
  head: string;
  /** `ci` and `mac` try next to nothing in a draft and are green. */
  isDraft: boolean;
  /** Where `main` stood after it was merged. */
  merged?: string;
}

/** A version that has begun and is not offered yet. */
export interface UnderWay {
  version: string;
  kind: 'release' | 'repair';
  /** The commit of its branch. */
  head: string;
  /** Whether its branch holds what the release leaves behind. */
  isKept: boolean;
  /** Whether anything but documents has changed on `main` since that was made. `prove` has not seen it then. */
  isOld: boolean;
  pull?: Pull;
  /** What the workflows say of the commit that gets the tag, or of the branch before that. */
  checks: Checks;
  /** The commit of its tag. */
  tag?: string;
  /** Whether that is the commit that was proved. Somebody can make a tag by hand. */
  isTagRight?: boolean;
  build?: Run;
  /** Whether what was signed lies at a draft that the owner can still offer. */
  hasDraft?: boolean;
  /** The run that looks at the trials by hand and approves the private copy. */
  offer?: Run;
  phone?: Run;
}

/** Everything that the act knows. It is read anew each time from git and GitHub, and kept nowhere. */
export interface Facts {
  main: string;
  checks: Checks;
  /** Every version that has a branch, a tag, a kept installation or a release. Its number is not used again. */
  used: string[];
  /** The version that an installed Xinu Host is offered now. */
  offered?: string;
  /** A version in the private list, while nobody has read it back as a Mac does. `offer` is the last run that was to do it. */
  unproven?: { version: string; offer?: Run };
  underWay?: UnderWay;
  /** Why no release can begin, one sentence for each. */
  against: string[];
  /** The phone has to be updated first, since the oldest app that can speak with this build is newer than before. */
  phoneFirst: boolean;
  /** Whether the relay has changed since the version that is offered. */
  isRelayNew: boolean;
}
