import { registerSystemJob } from '../engine/registry.ts';
import { onQuestion } from '../gateway/asked.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import type {} from '../pictures/types.ts';
import { promptPart } from '../prompt/parts.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import { registerBriefSection } from '../scheduler/brief.ts';
import { ownWords } from '../skills/hints.ts';
import { NONE } from '../tools/labels.ts';
import { due } from './behind.ts';
import { TrackerEnds, onTrackerEnd } from './end.ts';
import { captureHint } from './hint.ts';
import { type Eyes, PhotoEntries } from './photo.ts';
import { CaptureTalk, TRACKER_AGAIN, TRACKER_STOPPED, WHERE_TO } from './talk.ts';
import { weeklyLines } from './trends.ts';

export interface CaptureOptions {
  /** For tests: who reads the words in a picture. */
  eyes?: () => Eyes;
}

/** What the owner tells of stands in the right tracker, with nothing to set up (L91c). */
export function captureModule(o: CaptureOptions = {}): DaemonModule {
  let begin = (): void => undefined;
  let unfollow: (() => void) | null = null;
  return {
    name: 'capture',
    core: false,
    requires: [],
    wants: ['trackers'],
    wire(h) {
      const talk = new CaptureTalk({ clock: h.clock, trackers: () => h.port('trackers') });
      // Behind the tasks (5), the model of a talk (10) and the reminders (20), before the house (40).
      registerTurnHandler('capture', 30, talk.answer);
      const photos = new PhotoEntries({
        clock: h.clock,
        templates: () => h.port('trackers').templates(),
        eyes: () => o.eyes?.() ?? h.optional('pictures'),
        enter: (m, fit, photo) => ({
          handled: (t) => {
            talk.enter(t, m, fit, h.clock.now(), photo);
            return undefined;
          },
        }),
        isThere: (m) => ({
          handled: (t) => {
            talk.tells(t, m, 'I have that payment already, so I did not write it down again.');
            return undefined;
          },
        }),
      });
      registerTurnHandler('capture-photo', 31, photos.answer, { ms: 5_000, pictures: true });
      onQuestion(WHERE_TO, talk.where);
      onTrackerEnd();
      onNoticeAction(TRACKER_STOPPED, talk.onUndo, { alsoSettled: true });
      onNoticeAction(TRACKER_AGAIN, talk.onUndo, { alsoSettled: true });
      promptPart(
        'volatile',
        ({ runId, input }) =>
          Promise.try(() =>
            h.store.readTx((r) => {
              const run = r.prepare('SELECT bot, space, attended FROM runs WHERE id = ?').get([runId]);
              if (run?.['attended'] !== 1) return { capture: '', labels: NONE };
              return captureHint(r, {
                ...{ words: ownWords(input), bot: String(run['bot']), space: String(run['space']) },
              });
            }),
          ),
        ['capture'],
      );
      registerBriefSection('The week', (space, now) =>
        // Counted from the owner's own trackers, which belong to no account.
        Promise.try(() => ({ items: h.store.readTx((r) => weeklyLines(r, space, now)), accounts: [] })),
      );
      const ends = new TrackerEnds(h.clock);
      // Before the morning card, which stands beside what waits for the owner.
      registerSystemJob('capture.ends', 'daily@06:40', () =>
        Promise.try(() => h.store.tx((t) => ends.look(t))),
      );
      const answered = (): void => {
        for (const id of h.store.readTx((r) => due(r, h.clock.now())))
          try {
            h.store.tx((t) => talk.answered(t, id));
          } catch (e) {
            h.log.error('capture.answered', e, { card: id });
            putOff(id);
          }
      };
      const putOff = (id: string): void => {
        try {
          h.store.tx((t) => talk.failed(t, id));
        } catch (e) {
          // Nothing can be written at all now. It is still remembered, and the next minute tries both again.
          h.log.error('capture.put_off', e, { card: id });
        }
      };
      registerSystemJob('capture.answered', 'every@1m', () => Promise.try(answered));
      begin = () => {
        unfollow ??= h.store.onCommit((events) => {
          const isOurs = events.some((e) => {
            const { card } = e.payload as { card?: { kind: string; state: string } };
            return e.type === 'card.updated' && card?.kind === 'question' && card.state !== 'open';
          });
          if (isOurs) answered();
        });
        answered();
      };
    },
    async work(h) {
      if ((await h.need('trackers')) === 'ready') begin();
    },
    stop() {
      unfollow?.();
      unfollow = null;
      return Promise.resolve();
    },
  };
}
