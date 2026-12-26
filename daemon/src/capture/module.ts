import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { promptPart } from '../prompt/parts.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import { ownWords } from '../skills/hints.ts';
import { NONE } from '../tools/labels.ts';
import { settled } from './behind.ts';
import { captureHint } from './hint.ts';
import { CaptureTalk, TRACKER_AGAIN, TRACKER_STOPPED } from './talk.ts';

/** What the owner tells of stands in the right tracker, with nothing to set up (L91c). */
export function captureModule(): DaemonModule {
  let begin = (): void => undefined;
  let unfollow: (() => void) | null = null;
  return {
    name: 'capture',
    core: false,
    requires: ['trackers'],
    wire(h) {
      const talk = new CaptureTalk({ clock: h.clock, trackers: () => h.port('trackers') });
      // Behind the tasks (5), the model of a talk (10) and the reminders (20), before the house (40).
      registerTurnHandler('capture', 30, talk.answer);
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
      const answered = (ids: readonly string[]): void => {
        for (const id of ids)
          try {
            h.store.tx((t) => talk.answered(t, id));
          } catch (e) {
            // The row was not written, and the question is not asked again by itself.
            h.log.error('capture.answered', e, { card: id });
          }
      };
      begin = () => {
        unfollow ??= h.store.onCommit((events) => {
          const isOurs = events.some((e) => {
            const { card } = e.payload as { card?: { kind: string; state: string } };
            return e.type === 'card.updated' && card?.kind === 'question' && card.state !== 'open';
          });
          if (isOurs) answered(h.store.readTx(settled));
        });
        answered(h.store.readTx(settled));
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
