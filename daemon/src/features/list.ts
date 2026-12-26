/**
 * The parts that are on trial, and nothing else: one that has proved itself leaves this list and has no switch any more
 * (R-567). `tools/src/released/features.ts` reads these lines as text, so each value stands here as it is.
 */
export interface Feature {
  /** Whom to ask, and where: a part of the code. */
  home: string;
  /** What the owner reads beside the switch. */
  name: string;
  line: string;
  /** The day on which it joined this list. */
  since: string;
  /** The day by which the switch goes, at most 180 days after `since`, or after `moved` with the reason beside it. */
  until: string;
  moved?: string;
  why?: string;
  /** How it stands until the owner says something: for all bots, for none, or for this one alone. */
  start: 'on' | 'off' | { bot: string };
}

export const FEATURES = {
  trackers: {
    home: 'daemon/src/trackers',
    name: 'Lists that bots keep',
    line: 'Bots write what they collect into tables that you can read and correct.',
    since: '2026-12-26',
    until: '2027-06-01',
    start: 'on',
  },
} as const satisfies Readonly<Record<string, Feature>>;

export type FeatureId = keyof typeof FEATURES;
export const isFeature = (id: string): id is FeatureId => Object.hasOwn(FEATURES, id);
