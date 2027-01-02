import type { ApprovalDecision, JsonObject } from '@xinu/proto';
import type { TestContext } from 'node:test';
import type { FakeLine } from '../calls/support/fake-line.ts';
import type { FixtureWeb } from '../support/fixture-web.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import type { Said } from './said.ts';

/** What the model does when the owner says these words: one turn after another, until it has answered. */
export type Talk = Readonly<Record<string, readonly (Turn | ((seen: Seen) => Turn))[]>>;

/** What has to be the same after an update (rule 11 of L95). `a`, the tables themselves, needs no part. */
export type Letter = 'b' | 'c' | 'd' | 'e';

/** The daemon of a kept installation, with everything outside of it played by the test. */
export interface World {
  t: TestContext;
  d: WholeDaemon;
  /** The version of Xinu Host under which it runs: that of the release when it is made, a newer one when it is opened. */
  version: string;
  web: FixtureWeb;
  /** The phone line of this daemon, which is not real. */
  line: FakeLine;
  /** A new conversation. Gives its id. */
  thread(bot?: string, space?: string): Promise<string>;
  /** The owner says this and the run ends. Throws, with the end of the log, for one that ends in another way. */
  ask(thread: string, words: string, ends?: string): Promise<void>;
  /** All that the model was shown when it was asked last. */
  shown(): string;
  /** Answers the approval that waits in this conversation, and waits until its run rests. */
  decide(thread: string, decision: Extract<ApprovalDecision, 'once' | 'never'>, ends?: string): Promise<void>;
  /** Signs a change of the policy: the whole way that the app goes. */
  sign(item: JsonObject): Promise<void>;
  /** What the daemon has answered whenever the phone did something. */
  heard: Said[];
  /** What the tool of the test has sent since this daemon began. */
  sent: string[];
  /** Ends the sending that is under way, once the installation is kept. */
  letGo(): void;
}

/** How data comes back: from a set of the backup on a new Mac, or from the copy that an update has made. */
export type Way = 'set' | 'back';

/** One part of what an installation holds. `put` makes it, `tries` does with it what a user does, in every later build. */
export interface Part {
  name: string;
  letter: Letter;
  /** The first version whose kept installation has it. Without it: from the first release on. */
  since?: string;
  talk?: Talk;
  /** Gives what a user should find, as far as `tries` cannot know it. */
  put(w: World): Promise<JsonObject>;
  tries: (w: World, found: JsonObject) => Promise<void>;
  /**
   * What the owner does with it in the later build before they go back (rule 11 (h) of L95), so that the older data and
   * the world outside are no longer the same. What it gives stands in `found` as `between`. `returns` is then of the older
   * release, so it reads that, and does without it, as after a restore of a backup.
   */
  between?: (w: World, found: JsonObject) => Promise<JsonObject>;
  /**
   * What a user finds where the data itself came back, if that is less than after an update: permissions, and what waited,
   * have ended, and on a new Mac so has all that was in the old one alone. `tries` holds for a part without it.
   */
  returns?: (w: World, found: JsonObject, way: Way) => Promise<void>;
}
