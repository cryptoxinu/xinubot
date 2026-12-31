import { randomUUID } from 'node:crypto';
import type { DaemonModule } from '../../host.ts';
import { onNoticeAction } from '../../gateway/mount.ts';
import { registerTurnHandler } from '../../runtime/module.ts';
import { LOOP, registerHoldWords } from '../../scheduler/holds.ts';
import { registerJob, registerTrigger } from '../../scheduler/registries.ts';
import { watchedParts } from '../../scheduler/triggers/kinds.ts';
import { registerTriggerSource } from '../../scheduler/triggers/port.ts';
import { Habits } from './habits.ts';
import { RuleMaker } from './maker.ts';
import { mountRules } from './routes.ts';
import { forgetPresence } from './presence.ts';
import { OPENED, Runs, closeAgain } from './runner.ts';
import { forgetSigned } from './signed.ts';
import { AWAY, NO_ANSWER, Still } from './still.ts';
import { Starts } from './triggers.ts';
import { whyNotHandler } from './why-not.ts';
import { whyHandler } from './why.ts';

/** Rules for the home (L92b): each is an automation of L19 that code runs, and a card that says it in one sentence. */
export function houseRulesModule(): DaemonModule {
  let still: Still | null = null;
  let follow = (): (() => void) => () => undefined;
  return {
    name: 'houseRules',
    core: false,
    requires: [],
    wants: [
      'labels',
      'house',
      'houseTalk',
      'triggerHost',
      'fire',
      'fireLater',
      'automations',
      'sourceChanged',
    ],
    wire(h) {
      const { clock } = h;
      const store = () => h.store;
      const log = () => h.log;
      h.extend('devices', (d) =>
        d.onRevoked((t, id, { approvalOnly }) => (approvalOnly ? undefined : forgetPresence(t, id))),
      );
      h.extend('automations', (a) => a.onEnded((t, id) => forgetSigned(t, id)));
      // No port is there yet while the modules are wired, and all of this works on the house itself.
      h.extend('house', (house) => {
        const talk = () => h.port('houseTalk');
        const host = () => h.port('triggerHost');
        // In a start without the scheduler no rule begins, and the house goes on by hand.
        const areKept = (): boolean => h.optional('triggerHost') !== null;
        const starts = new Starts({ house, clock, log, store, host, fire: () => h.port('fire') });
        const runs = new Runs({
          ...{ house, clock, store, host, fireLater: () => h.port('fireLater') },
          up: () => h.optional('upRecord'),
          labels: () => h.port('labels'),
        });
        const maker = new RuleMaker({
          ...{ house, talk, clock, host },
          automations: () => h.port('automations'),
          changed: () => h.port('sourceChanged'),
        });
        const habits = new Habits({ house, clock, log, maker, automations: () => h.port('automations') });
        const holds = new Still({ house, clock, log, store, host, freed: (t, s) => starts.freed(t, s) });
        still = holds;

        registerTrigger('house', {
          ...watchedParts({ store, newArming: randomUUID, now: () => clock.now() }),
          // What happens at home is the owner's own. It starts at once, as somebody stands in the dark until then.
          ...{ firedBy: 'owner', immediate: true, keeps: true },
        });
        registerTriggerSource('house', starts.source);
        registerJob('house', runs.run, runs.parts);
        onNoticeAction(OPENED, (t, card, action, c) => closeAgain(talk(), t, card, action, c));
        registerHoldWords(LOOP, 'It ran 6 times in a minute, or rules set each other off. I stopped it.');
        registerHoldWords(AWAY, 'The server is not at home.');
        registerHoldWords(NO_ANSWER, 'The house does not answer.');

        house.acts.onNews((t, n) => {
          if (!areKept()) return;
          starts.heard(t, n);
          habits.heard(t, n);
        });
        house.acts.onAsBefore((t, a) => {
          if (areKept()) starts.asBefore(t, a);
        });
        house.onScene((t, group, cause) => {
          if (areKept()) starts.sceneRan(t, group, cause);
        });
        house.onSilence((t, parts) => {
          if (areKept()) starts.silent(t, parts);
        });
        house.onPlaced(() => {
          if (areKept()) holds.look();
        });
        house.heldBy(holds.held);
        h.provide('houseRules', maker);
        registerTurnHandler(
          'house_why',
          41,
          whyHandler({
            ...{ house, talk, now: () => clock.now() },
            ranBy: (r, id, there) => maker.ranBy(r, id, there),
          }),
        );
        registerTurnHandler(
          'house_why_not',
          42,
          whyNotHandler({
            ...{ house, talk, now: () => clock.now() },
            automations: () => h.port('automations'),
          }),
        );
        mountRules({ maker, starts, clock });
        follow = () =>
          h.store.onCommit((events) => {
            if (events.some((e) => e.type === 'automation.changed')) holds.look();
          });
      });
    },
    async work(h, attempt) {
      const [, scheduler] = await Promise.all([h.need('house'), h.need('scheduler')]);
      if (attempt.signal.aborted || scheduler === 'off') return;
      const unfollow = follow();
      attempt.signal.addEventListener('abort', unfollow, { once: true });
      still?.look();
    },
    stop() {
      still?.close();
      return Promise.resolve();
    },
  };
}
