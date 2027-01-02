import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Trigger } from '../scheduler/automation.ts';
import { FolderEars, type WatchFolder } from '../scheduler/triggers/folder-ears.ts';
import type { Look, TriggerSource, Watch } from '../scheduler/triggers/port.ts';
import { placeOf, placesOf } from '../scheduler/triggers/rows.ts';
import type { Store } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import type { News } from './follow.ts';
import { fileOf } from './link.ts';
import { FOLLOW, SOURCE, linkNamed, linkIn } from './starts.ts';

type At = { space: string; collection: string };
type ByEvent = Extract<Trigger, { kind: 'event_source' }>;
/** What a look leaves for the next one. */
interface Was {
  /** The facts for which it started a step last, how often it did so, and when. */
  facts?: string;
  times?: number;
  at?: number;
  /** The file was written this moment, and may be in the middle of it until then. */
  until?: number;
}

/** What the system does not tell of, as on a disk in the network, is found so. */
const EVERY_MINUTES = 5;
/** So long a step has until its file is looked at again. As long as the news stay the same it is twice as long each time. */
const AGAIN_MS = 30_000;
const LONGEST_MS = 60 * 60_000;
const again = ({ at = 0, times = 1 }: Was): number => at + Math.min(AGAIN_MS * 2 ** (times - 1), LONGEST_MS);

/**
 * Starts the step of a tracker when its sheet is another one than the link has seen. It compares with the link and not with
 * its own last look, so whatever came in between is found: a stop of the daemon, a restore, a disk that was away.
 */
export class SheetSource implements TriggerSource<ByEvent> {
  readonly #p: { clock: Clock; news: (w: At, signal: AbortSignal) => Promise<News | null> };
  readonly #ears: FolderEars;

  constructor(p: {
    store: () => Pick<Store, 'readTx'>;
    clock: Clock;
    news: (w: At, signal: AbortSignal) => Promise<News | null>;
    tell: () => void;
    watch?: WatchFolder;
  }) {
    this.#p = p;
    this.#ears = new FolderEars({
      ...{ clock: p.clock, tell: p.tell },
      isWanted: (place) =>
        p
          .store()
          .readTx((r) => placesOf(r, `registered:${SOURCE}`))
          .includes(place),
      ...(p.watch === undefined ? {} : { watch: p.watch }),
    });
  }
  close(): void {
    this.#ears.close();
  }

  everyMinutes(): number {
    return EVERY_MINUTES;
  }
  check(_: Reader, w: Watch<ByEvent>): void {
    if (w.a.job?.runner !== FOLLOW)
      throw new XinuError('invalid_argument', 'this starts nothing but the step of a tracker', {
        field: 'trigger',
      });
  }
  describe(r: Reader, t: ByEvent): string {
    const link = t.source.type === 'registered' ? linkNamed(r, t.source.params) : null;
    return link === null ? 'when its sheet changes' : `when ${fileOf(link)} changes`;
  }
  nextAt(_: Watch<ByEvent>, state: Json): number | null {
    const was = state as unknown as Was;
    return was.until ?? (was.facts === undefined ? null : again(was));
  }

  async poll(w: Watch<ByEvent>, state: Json | null, signal: AbortSignal): Promise<Look> {
    const answer = (firings: Look['firings'], next: Was): Look => ({
      ...{ firings, state: next as unknown as Json },
    });
    const at = w.trigger.source.type === 'registered' ? linkIn(w.trigger.source.params) : null;
    if (at === null) return answer([], {});
    let news = await this.#p.news(at, signal);
    // Looked at once more when somebody listens there, so that nothing falls between the two.
    if (typeof news?.real === 'string' && this.#ears.follow(placeOf(w), dirname(news.real)))
      news = await this.#p.news(at, signal);
    if (news === null) return answer([], {});
    const { facts, until } = news;
    if (facts === undefined) return answer([], until === undefined ? {} : { until });
    const was = (state ?? {}) as Was;
    const now = this.#p.clock.now();
    const isSame = was.facts === facts;
    if (isSame && now < again(was) && now >= (was.at ?? 0)) return answer([], was);
    return answer([{ key: `s:${randomUUID()}`, labels: NONE }], {
      ...{ facts, at: now, times: isSame ? (was.times ?? 0) + 1 : 1 },
    });
  }
}
