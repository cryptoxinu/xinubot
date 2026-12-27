import type { TodayRow } from '@xinu/proto';
import type { HomeRepo } from '../../bots/home-repo.ts';
import type { Proposal } from '../../bots/proposals.ts';
import type { Roster } from '../../bots/roster.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { idMaker } from '../../ids.ts';
import type { Logger } from '../../log.ts';
import { names, toolsOf } from '../../policy/settings.ts';
import type { Clock } from '../../ports.ts';
import { type FirstCost, LEARN_LOOP, offeredBudget } from '../../scheduler/offer.ts';
import type { GateInput, GateOutput } from '../../scheduler/registries.ts';
import { findAutomation } from '../../scheduler/rows.ts';
import type { Automations } from '../../scheduler/versions.ts';
import type { Store, Tx } from '../../store/index.ts';
import { NONE } from '../types.ts';
import { type Finding, type Place, collect, keepFindings } from './collect.ts';
import { gateOf, wantedOnes } from './gate.ts';
import { LOOP_TOOLS, inOneLine, loopAutomation, offerWords } from './loop.ts';
import { isOfferRefused, refuseOffer, refuseProposal } from './refused.ts';

/** So many findings are worth a question to the owner (rule 35). */
const WORTH = 3;

export interface LearningParts {
  store: () => Store;
  clock: Clock;
  log: () => Logger;
  newId: ReturnType<typeof idMaker>;
  home: () => HomeRepo;
  roster: () => Roster;
  automations: () => Automations | null;
  firstCost: () => FirstCost | null;
}
declare module '../../host.ts' {
  interface PortMap {
    learning: Learning;
  }
}

/** The weekly look back: what code finds, when a model may judge it, and when the owner is asked to turn that on. */
export class Learning {
  readonly #o: LearningParts;

  constructor(o: LearningParts) {
    this.#o = o;
  }

  /** What there is now, written down as ids and counts. */
  #collect(t: Tx, at: Place): Finding[] {
    const now = this.#o.clock.now();
    const spaces = this.#o.roster().find(t, at.bot)?.rights.spaces ?? [];
    const found = collect(t, { ...at, now }, { home: this.#o.home().view(t), spaces });
    keepFindings(t, { ...at, now }, found);
    return found;
  }

  /** The gate of the loop (rule 20). */
  gate(i: GateInput): GateOutput {
    return this.#o.store().tx((t) => {
      const s = findAutomation(t, { bot: i.bot, slug: i.automation });
      if (s === null) return { wake: false };
      const at = { bot: i.bot, space: s.space };
      return gateOf(t, at, i, this.#collect(t, at));
    });
  }

  /** Each week, for every bot, with the loop on or off. It asks no model. */
  async weekly(): Promise<void> {
    const bots = this.#o.store().readTx((r) => this.#o.roster().all(r));
    for (const bot of bots) {
      if (bot.state !== 'active') continue;
      try {
        await this.#week(bot.slug, bot.rights.spaces);
      } catch (e) {
        // That of one bot is not in the way of the others.
        this.#o.log().error('learn.collect', e);
      }
    }
  }
  async #week(bot: string, spaces: readonly string[]): Promise<void> {
    let best: { space: string; found: Finding[] } | null = null;
    for (const space of spaces) {
      const at = { bot, space };
      const found = this.#o
        .store()
        .tx((t) => wantedOnes(t, at, this.#collect(t, at), this.#o.clock.now()));
      if (best === null || found.length > best.found.length) best = { space, found };
    }
    const isWorth = best !== null && best.found.length >= WORTH;
    if (best === null || !isWorth || !this.#mayOffer(bot)) return this.#withdraw(bot);
    await this.#offer({ bot, space: best.space }, best.found);
  }

  #mayOffer(bot: string): boolean {
    return this.#o.store().readTx((r) => {
      // It was on once: whoever has switched it off has had the question.
      const wasOn = (findAutomation(r, { bot, slug: LEARN_LOOP })?.approvedVersion ?? null) !== null;
      return !wasOn && !isOfferRefused(r, bot, this.#o.clock.now()) && this.#tools(r, bot) !== null;
    });
  }
  /** Null: this bot cannot propose anything, so there is nothing to turn on. */
  #tools(r: Reader, bot: string): string[] | null {
    const has = toolsOf(r, bot);
    const tools = LOOP_TOOLS.filter((x) => has === null || names(has, x, '*'));
    return tools.includes('skill_admin') && tools.includes('skill') ? tools : null;
  }
  /** What was offered last week has gone. */
  #withdraw(bot: string): void {
    this.#o.store().tx((t) => {
      const open = this.#o.automations()?.offers(t) ?? [];
      for (const o of open) if (o.id.bot === bot) this.#o.automations()?.withdraw(t, o.proposalId);
    });
  }

  async #offer(at: Place, found: readonly Finding[], threadId?: string): Promise<boolean> {
    const automations = this.#o.automations();
    const { tools, name } = this.#o.store().readTx((r) => ({
      tools: this.#tools(r, at.bot),
      name: this.#o.roster().find(r, at.bot)?.file?.name ?? at.bot,
    }));
    if (automations === null || tools === null) return false;
    const draft = loopAutomation({ ...at, tools, budget: { perRunMicro: 0, perDayMicro: 0 } });
    const budget = await offeredBudget(this.#o.firstCost(), draft, at);
    const a = loopAutomation({ ...at, tools, budget });
    const words = offerWords(name, found, budget.perRunMicro);
    this.#o.store().tx((t) => {
      automations.propose(t, a, {
        // The daemon asks, in words of its own, and nothing that anybody has said is in them.
        ...{ bot: at.bot, by: 'bot', labels: NONE, given: [], provenance: 'template' },
        ...(threadId === undefined ? {} : { threadId }),
        offer: { ...words, line: inOneLine(words) },
      });
    });
    return true;
  }

  /** The owner has asked for it in a chat. The answer is on a card, also with full access: no bot turns it on. */
  async ask(at: Place & { threadId: string; attended: boolean }): Promise<'on' | 'asked'> {
    if (!at.attended) throw new XinuError('policy_blocked', 'only the owner asks for this, in a chat');
    const s = this.#o.store().readTx((r) => findAutomation(r, { bot: at.bot, slug: LEARN_LOOP }));
    if (s !== null && s.enabled && s.approvedVersion !== null) return 'on';
    if (!(await this.#offer(at, [], at.threadId)))
      throw new XinuError('unsupported', 'you have no tools to propose changes with', {
        notYet: 'tools',
      });
    return 'asked';
  }

  /** One row in Today for each bot with an offer that waits, and nothing that rings. */
  rows(r: Reader, space: string): TodayRow[] {
    return (this.#o.automations()?.offers(r) ?? []).flatMap(({ id, space: of, offer }): TodayRow[] =>
      of === space && id.slug === LEARN_LOOP
        ? [
            {
              ...{ id: `learn:${id.bot}`, kind: 'learn_offer', title: offer.title, why: offer.why },
              ...{ actions: ['open'], more: [], on: { screen: 'inbox', bot: id.bot, slug: id.slug } },
            },
          ]
        : [],
    );
  }

  refusedOffer(t: Tx, bot: string): void {
    refuseOffer(t, { id: this.#o.newId('tmb'), bot, at: this.#o.clock.now() });
  }
  /** The same finding is not judged again for 90 days (rule 22). */
  refusedProposal(t: Tx, p: Pick<Proposal, 'source'>): void {
    const { evidence, bot } = p.source as { evidence?: string[]; bot?: string };
    if (evidence === undefined || evidence.length === 0 || bot === undefined) return;
    const findings = t
      .prepare('SELECT space, key, refs FROM learn_findings WHERE bot = ?')
      .all([bot])
      .map((x) => ({
        ...{ space: String(x['space']), key: String(x['key']) },
        refs: JSON.parse(String(x['refs'])) as string[],
      }));
    refuseProposal(t, { id: this.#o.newId('tmb'), bot, evidence, findings, at: this.#o.clock.now() });
  }
}
