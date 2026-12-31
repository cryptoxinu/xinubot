import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import type { ActResult, BrowserAct } from './types.ts';

/** One act on a page of a site that is watched, right before the page is given anything. */
export interface WatchedPress {
  runId: string;
  tab: string;
  /** The action that the owner said yes to. Undefined for what needed none. */
  actionId: string | undefined;
  url: string;
  /** What it does to the page: what is typed counts as well, for it is what a later press sends. */
  typed?: { text: string; replace: boolean; stepId: string; field: string; search?: boolean };
  kind?: BrowserAct['kind'];
  control?: string;
  /** It opens the choice of files. */
  opensFileChooser?: boolean;
  /** It only reads or looks something up. */
  isHarmless: boolean;
  /** What stands in the fields around the control. */
  fields: readonly string[];
  /** What each of these fields is called, in the same order. */
  labels?: readonly string[];
}
/**
 * A site on which one press puts something before others that may not go out twice. `before` runs in the last check and
 * throws to keep the page from being touched. It can run twice for one press.
 */
export interface PressGate {
  watches(host: string): boolean;
  /** At proposal, before the approval or the order reader sees a press on X. */
  xPosts?(p: WatchedPress): string[] | undefined;
  /** Before the page is asked for anything: what only the site can answer. It throws to keep the page from being touched. */
  look?(p: WatchedPress): Promise<void>;
  before(p: WatchedPress): void;
  /** Whether this press was let through by `before` and waits for its outcome. */
  waits(actionId: string): boolean;
  /**
   * Whether the outcome of a press that it let through is known. `null`: it was none that counts. `outline`: what the page
   * shows after it, empty when nobody could look.
   */
  after(
    actionId: string,
    was: string,
    done: ActResult,
    outline: string,
  ): 'done' | 'refused' | 'unknown' | null;
  /** An action of the browser has moved on. */
  follow(t: Tx, actionId: string, from: string | null, state: string): void;
}
const gates = new Registry<string, PressGate>('gate before a press');
export const registerPressGate = (name: string, g: PressGate): void => gates.add(name, g);
/** Names of controls that need no question. On a watched site every press is looked at, whatever its control is called. */
export const allowedAt = (origin: string, names: readonly string[]): readonly string[] =>
  pressGateFor(origin) === null ? names : [];
export function pressGateFor(url: string): PressGate | null {
  const host = URL.parse(url)?.hostname ?? '';
  return (
    gates
      .keys()
      .flatMap((k) => gates.get(k) ?? [])
      .find((g) => g.watches(host)) ?? null
  );
}
