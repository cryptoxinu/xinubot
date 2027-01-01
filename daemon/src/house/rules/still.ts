import type { HouseHeld } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { Visibility } from '../../gateway/private.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { inForce } from '../../scheduler/holds.ts';
import type { TriggerHost } from '../../scheduler/module.ts';
import { isShown } from '../../scheduler/routes.ts';
import { type Stored, audienceOf, automationsWhere, findAutomation } from '../../scheduler/rows.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { House } from '../house.ts';
import { type PartRow, readLinks, readPart } from '../rows.ts';
import { listed } from '../words.ts';
import { houseOf } from './place.ts';
import { allTargets, partsOf } from './reach.ts';
import { endWait, ruleIn } from './triggers.ts';
import { type HouseRule, WINDOW } from './types.ts';
import { isDanger } from './when.ts';

export const AWAY = 'house_away';
export const NO_ANSWER = 'house_no_answer';
const CAUSES = [AWAY, NO_ANSWER] as const;
type Why = (typeof CAUSES)[number];

interface StillParts {
  house: House;
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  host: () => TriggerHost;
  /** This rule is held no more. */
  freed: (t: Tx, s: Stored) => void;
}

/** Holds the rules whose things nobody can reach from here now, so that nothing fires blind (R-482, point 6). */
export class Still {
  readonly #p: StillParts;
  #isAsked = false;
  #isOver = false;

  constructor(p: StillParts) {
    this.#p = p;
  }

  close(): void {
    this.#isOver = true;
  }
  /** After the change that it is called in. */
  look(): void {
    if (this.#isAsked || this.#isOver) return;
    this.#isAsked = true;
    queueMicrotask(() => {
      this.#isAsked = false;
      if (this.#isOver) return;
      try {
        this.now();
      } catch (e) {
        this.#p.log().error('house.rules.hold', e);
      }
    });
  }
  now(): void {
    const { store, host } = this.#p;
    const all = store().readTx((r) =>
      automationsWhere(r, 'enabled = 1').flatMap((s) => {
        const rule = ruleIn(inForce(host().p, r, s));
        const why = rule === null ? 'same' : this.#whyNot(r, rule);
        const stands = CAUSES.filter((c) => s.holds.some((h) => h.cause === c));
        const isAsIs = why === 'same' || (why === null ? stands.length === 0 : stands.join() === why);
        return isAsIs || rule === null ? [] : [{ s, rule, why, stands }];
      }),
    );
    if (all.length === 0) return;
    store().tx((t) => {
      for (const x of all) this.#put(t, x);
    });
  }
  #put(t: Tx, x: { s: Stored; rule: HouseRule; why: Why | null; stands: readonly Why[] }): void {
    const { holds, p } = this.#p.host();
    const since = Math.min(...x.s.holds.map((h) => h.since));
    // What was due in a time that is longer than its window is over, and needs no card for each.
    const isLong = this.#p.clock.now() - since > (x.rule.window ?? WINDOW) * 1000;
    if (x.why === null && isLong) {
      const { when } = x.rule;
      // These watches keep hearing changes even while held. Keep the start of an ongoing condition, if any.
      if (when !== null && (isDanger(when) || ('state' in when && when.for !== undefined)))
        endWait(p, t, x.s, 'held');
      else holds.fromNow(t, x.s, 'held');
    }
    if (x.why !== null) holds.add(t, x.s, x.why);
    for (const cause of x.stands) if (cause !== x.why) holds.end(t, x.s, cause);
    const s = x.why === null ? findAutomation(t, x.s) : null;
    if (s?.holds.length === 0) this.#p.freed(t, s);
  }

  /** `same`: nobody can say it now, so what was so stays so. */
  #whyNot(r: Reader, rule: HouseRule): Why | null | 'same' {
    const { house } = this.#p;
    const { keeper } = house;
    // What goes through the account of its maker is reached from anywhere.
    const view = houseOf(house, r);
    const local = partsOf(rule, view)
      .flatMap((id) => readPart(r, id) ?? [])
      .filter((p) => p.via === undefined || p.via.isNear === true);
    if (local.length === 0) return null;
    // A rule for a house elsewhere alone stands and falls with its Mac. In one for both, what is there is told by itself.
    if (local.every((p) => p.home !== undefined)) return farWhy(house, r, local);
    // A ready Mac can do its own steps. A sensor or a condition alone is not a step.
    const far = local.filter((p) => p.home !== undefined);
    if (far.length > 0) {
      const targets = allTargets([...rule.do, ...(rule.then?.do ?? [])], rule.except ?? [], view);
      const there = far.filter((p) => targets.some((x) => x.part === p.id));
      if (there.length > 0 && farWhy(house, r, there) === null) return null;
    }
    if (keeper.place === 'away') return AWAY;
    if (keeper.place !== 'here') return 'same';
    const own = local.filter((p) => p.via === undefined && p.home === undefined);
    if (own.length < local.length) return null;
    // It starts anew in a moment, and one act is tried for longer than that.
    if (keeper.reach === 'lost') return keeper.isReconnecting ? NO_ANSWER : 'same';
    const silent = new Set(silentBridges(r).map((l) => l.id));
    return own.every((p) => p.link !== undefined && silent.has(p.link)) ? NO_ANSWER : null;
  }

  /**
   * Said once for the whole house, and not on a card for each rule. A device hears of the rules that it can see, and who
   * asks without one of those that are for all.
   */
  readonly held = (r: Reader, deviceId?: string): HouseHeld | null => {
    const seen = deviceId === undefined ? null : new Visibility(r, deviceId);
    const held = automationsWhere(r, "enabled = 1 AND holds <> '[]'").filter(
      (s) =>
        s.holds.some((h) => h.cause === AWAY || h.cause === NO_ANSWER) &&
        (seen === null ? audienceOf(r, s) === 'space' : isShown(seen, s)),
    );
    if (held.length === 0) return null;
    const isAway = held.some((s) => s.holds.some((h) => h.cause === AWAY));
    const silent = silentBridges(r).map((l) => l.name);
    const who =
      silent.length === 0 ? 'the house does' : `${listed(silent)} ${silent.length === 1 ? 'does' : 'do'}`;
    const isServer = this.#p.house.keeper.place === 'away';
    const away = isServer ? 'the server is not at home' : 'your Mac in another house is away';
    return { rules: held.length, words: isAway ? `Held: ${away}.` : `Held: ${who} not answer.` };
  };
}
function farWhy(house: House, r: Reader, parts: readonly PartRow[]): Why | null | 'same' {
  const all = parts.map((p) => house.homes.far(r, p.home ?? '')?.reach ?? 'away');
  if (all.includes('here')) return null;
  return all.every((reach) => reach === 'away') ? AWAY : 'same';
}
const silentBridges = (r: Reader) =>
  readLinks(r).filter((l) => l.kind === 'bridge' && l.reach === 'no_answer');
