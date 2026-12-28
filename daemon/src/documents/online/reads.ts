import { sourceRef } from '../../connections/registry.ts';
import { sureTime } from '../../engine/nights.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { OnlinePlace } from './source.ts';

const DAY_MS = 24 * 60 * 60_000;
/** As long as an edit can be taken back. A file that was read before that is read again. */
const KEPT_DAYS = 30;

interface ReadsParts {
  clock: Pick<Clock, 'now'>;
  store: () => Store;
}

/**
 * Which files at a service a conversation has read, and as what (rule 28). The labels of a conversation say only that it
 * has read something private. It outlives a restart, as the yes of the owner may come after one.
 */
export class OnlineReads {
  readonly #p: ReadsParts;
  constructor(p: ReadsParts) {
    this.#p = p;
  }
  note(threadId: string, { account, fileId }: OnlinePlace, tag: string): void {
    const { clock, store } = this.#p;
    store().tx((t) =>
      t
        .prepare(
          `INSERT INTO online_reads (thread_id, source, tag, account_id, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT DO UPDATE SET created_at = excluded.created_at`,
        )
        .run([threadId, sourceRef(account, fileId), tag, account, clock.now()]),
    );
  }
  /** The digests that this conversation knows the file by. The days count also where nobody has tidied up. */
  of(threadId: string, { account, fileId }: OnlinePlace): string[] {
    const { clock, store } = this.#p;
    return store()
      .readTx((r) =>
        r
          .prepare('SELECT tag FROM online_reads WHERE thread_id = ? AND source = ? AND created_at > ?')
          .all([threadId, sourceRef(account, fileId), sureTime(r, clock.now()) - KEPT_DAYS * DAY_MS]),
      )
      .map((x) => String(x['tag']));
  }
  tidy(): void {
    const { clock, store } = this.#p;
    store().tx((t) =>
      t
        .prepare(
          'DELETE FROM online_reads WHERE created_at <= ? OR thread_id NOT IN (SELECT id FROM threads)',
        )
        .run([sureTime(t, clock.now()) - KEPT_DAYS * DAY_MS]),
    );
  }
}
