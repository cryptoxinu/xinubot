import type { Credentials } from '../../../connections/types.ts';
import type { Standing } from '../types.ts';

export type WithLabels = Standing & { labels: string[] };

export interface LabelChange {
  add: readonly string[];
  remove: readonly string[];
}
/** Only the difference goes out, but the answer must account for the whole request. */
export interface LabelPlan extends LabelChange {
  wanted: LabelChange;
  rememberCreated(ids: ReadonlyMap<string, string>): void;
}

/** In request order, including names which did not exist. Never keep the rest of the directory. */
export const requestedIds = ({ add, remove }: LabelChange, ids: ReadonlyMap<string, string>) =>
  [...add, ...remove].map((name) => ids.get(name.toLowerCase()) ?? null);

/**
 * What changes one mail at a provider, each asked once, under the signal of the credentials. Whoever calls it has just read
 * how the mail stands. It throws `EffectNotApplied` only when the service has clearly refused, or was never asked.
 */
export interface Changer {
  /** Null for a provider that knows folders alone. It gives whether the answer shows the mail as it was to become. */
  label: ((c: Credentials, id: string, was: WithLabels, change: LabelPlan) => Promise<boolean>) | null;
  /** Whether a name is one of the provider's own, which does something else than to label: `Trash` deletes. */
  isTaken(name: string): boolean;
  /** `folder`: the provider's own id of the place, where it has one. */
  move(c: Credentials, id: string, way: Way, folder?: string): Promise<Moved>;
}
/** The places between which a mail is moved. The Trash is the service's own, which empties it by itself after a while. */
export type Place = 'inbox' | 'archive' | 'bin';
export interface Way {
  from: Place;
  to: Place;
}
export interface Moved {
  /** The id that it has there, or null when the provider does not say it. */
  id: string | null;
  /** Whether the answer shows that it lies there. Else the provider has only taken it. */
  isSeen: boolean;
}
/** Names of labels are the same for a provider, whatever capitals they have. */
export const isSame = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
export const holds = (all: readonly string[], name: string): boolean => all.some((x) => isSame(x, name));
