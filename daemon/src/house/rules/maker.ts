import type { Json, JsonObject } from '@xinu/proto';
import { audienceOfThreads, mayHear } from '../../engine/automation-visibility.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Automation, AutomationId, Trigger } from '../../scheduler/automation.ts';
import { inForce, tellIn } from '../../scheduler/holds.ts';
import type { TriggerHost } from '../../scheduler/module.ts';
import { firstOf } from '../../scheduler/occurrences.ts';
import { isByHand } from '../../scheduler/registries.ts';
import { type Stored, audienceOf, findAutomation, placeFor, readStored } from '../../scheduler/rows.ts';
import type { SourceChanged } from '../../scheduler/triggers/port.ts';
import type { Asked, Automations } from '../../scheduler/versions.ts';
import type { Tx } from '../../store/index.ts';
import { asWords } from '../grammar.ts';
import type { House } from '../house.ts';
import type { HouseTalk } from '../talk.ts';
import { type Fault, checkRule, plainRule } from './check.ts';
import { startWords } from './overlap.ts';
import { withField } from './pills.ts';
import { houseOf, setPlace } from './place.ts';
import { allTargets } from './reach.ts';
import { ruleIn } from './triggers.ts';
import type { HouseRule, Place } from './types.ts';

const LONGEST_SLUG = 40;

/** How a rule came to do something, for "why". `how`: "at sunset". */
export interface RanBy {
  name: string;
  how: string;
}
declare module '../../host.ts' {
  interface PortMap {
    houseTalk: HouseTalk;
    houseRules: Pick<RuleMaker, 'make' | 'ranBy' | 'place'>;
  }
}
export interface Wished {
  name: string;
  rule: unknown;
  /** One of the triggers of L19, for a rule whose `when` is null. */
  trigger?: Trigger;
}

/** Makes a rule of what a bot has typed, and changes one by its pills. What the owner reads of it is made by code. */
export class RuleMaker {
  readonly #p: {
    house: House;
    talk: () => HouseTalk;
    clock: Clock;
    host: () => TriggerHost;
    automations: () => Automations;
    changed: () => SourceChanged;
  };

  constructor(p: {
    house: House;
    talk: () => HouseTalk;
    clock: Clock;
    host: () => TriggerHost;
    automations: () => Automations;
    changed: () => SourceChanged;
  }) {
    this.#p = p;
  }

  /** Puts it before the owner. What is wrong with it is told, and then nothing was written. */
  make(
    t: Tx,
    w: Wished,
    from: Omit<Asked, 'given' | 'by'> & { space: string },
  ): { faults: Fault[] } | { slug: string } {
    const faults = checkRule(w.rule, houseOf(this.#p.house, t));
    if (faults.length > 0) return { faults };
    const rule = plainRule(w.rule as HouseRule);
    if ((rule.when === null) === (w.trigger === undefined))
      return {
        faults: [
          { field: 'trigger', what: 'a rule has either its own when, or when null and a trigger beside it' },
        ],
      };
    const { space, ...asked } = from;
    const slug = this.#slugFor(t, asked, w.name);
    const a: Automation = {
      ...{ name: w.name, slug, ...formOf(rule, w.trigger) },
      ...{ delivery: { space, notify: 'log' }, tools: [], budget: { perRunMicro: 0, perDayMicro: 0 } },
      ...{ model: 'background', missed: 'run_once', priority: 'normal', provenance: 'bot' },
    };
    this.#p.automations().propose(t, a, { ...asked, by: 'bot', given: [] });
    return { slug };
  }
  /**
   * A rule of the same name is made anew. The name of another automation stays with that, and one of a private talk is not
   * there for any other talk: its rule gets a place of its own.
   */
  #slugFor(t: Tx, { bot, threadId }: Pick<Asked, 'bot' | 'threadId'>, name: string): string {
    const there = audienceOfThreads(t, [threadId ?? null]);
    const isHeard = (s: Stored): boolean => mayHear(there, audienceOf(t, s));
    const words = asWords(name)
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const base = `home-${words === '' ? 'rule' : words}`.slice(0, LONGEST_SLUG).replace(/-+$/, '');
    for (let n = 1; ; n++) {
      const { slug } = placeFor(t, { bot, slug: n === 1 ? base : `${base}-${n}` }, isHeard);
      if (findAutomation(t, { bot, slug }) === null) return slug;
      const a = this.#p.automations().latest(t, { bot, slug });
      if (ruleIn(a) !== null && a !== null && asWords(a.name) === asWords(name)) return slug;
    }
  }

  /** One pill: one field of the rule, and no model. */
  patch(t: Tx, id: AutomationId, { field, value }: { field: string; value: Json }, deviceId: string): void {
    const { rule } = this.#latest(t, id);
    const wanted = withField(rule as unknown as Json, field, value);
    const [fault] = checkRule(wanted, houseOf(this.#p.house, t));
    if (fault !== undefined) throw new XinuError('invalid_argument', fault.what, { field: fault.field });
    const next = plainRule(wanted as unknown as HouseRule);
    this.#p.automations().edit(t, id, (a) => ({ ...a, ...formOf(next, a.trigger) }), deviceId);
  }

  /** Its first acts once, as if the owner had asked for them, with a card that can take them back (rule 42). */
  tries(t: Tx, id: AutomationId, deviceId: string): void {
    const { house, talk, host } = this.#p;
    const { rule } = this.#latest(t, id);
    const targets = allTargets(rule.do, rule.except ?? [], houseOf(house, t));
    if (targets.length === 0) throw new XinuError('conflict', 'nothing that it sets is there now');
    const cause = `you:${deviceId}` as const;
    talk().do(t, { threadId: tellIn(host().p, t, readStored(t, id)) }, targets, cause);
    for (const { scene } of rule.do) if (scene !== undefined) house.sceneRan(t, scene, cause);
  }
  #latest(r: Reader, id: AutomationId): { a: Automation; rule: HouseRule } {
    const a = findAutomation(r, id) === null ? null : this.#p.automations().latest(r, id);
    const rule = ruleIn(a);
    if (a === null || rule === null) throw new XinuError('not_found', 'there is no such rule for the home');
    return { a, rule };
  }

  /** Every rule that goes by the sun is worked out anew. */
  place(t: Tx, p: Place & { label: string }): void {
    setPlace(t, p, this.#p.clock.now());
    this.#p.changed()('house');
  }

  ranBy(r: Reader, occurrence: string): RanBy | null {
    const row = r
      .prepare('SELECT bot, automation AS slug, trigger_key AS key FROM occurrences WHERE id = ?')
      .get([occurrence]);
    if (row === undefined) return null;
    const id = { bot: String(row['bot']), slug: String(row['slug']) };
    const a = inForce(this.#p.host().p, r, id);
    const rule = ruleIn(a);
    if (a === null || rule === null) return null;
    const key = String(row['key']);
    if (firstOf(key) !== null) return { name: a.name, how: 'as its later step' };
    if (isByHand(key)) return { name: a.name, how: 'when it was started by hand' };
    const how = rule.when === null ? 'at its time' : startWords(rule.when, houseOf(this.#p.house, r));
    return { name: a.name, how };
  }
}

/** What starts a rule stands in the rule and as the trigger of its automation, and both are always the same. */
const formOf = (rule: HouseRule, trigger: Trigger | undefined): Pick<Automation, 'trigger' | 'job'> => ({
  trigger:
    rule.when === null && trigger !== undefined
      ? trigger
      : { kind: 'house', when: rule.when as unknown as JsonObject },
  job: { runner: 'house', params: rule as unknown as JsonObject },
});
