import type { ActionContent, VaultEnvelope, VaultWrap } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { putNotice } from '../../engine/health.ts';
import { type Reader, findRun, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Helper } from '../../helper/client.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { doubtOf } from '../../policy/steps.ts';
import { type Store, type Tx, openOf } from '../../store/index.ts';
import type { ToolResult } from '../../tools/types.ts';
import { type Given, type Wish, askHost } from './ask-host.ts';
import { PAYLOAD, stillMay } from './plan.ts';
import {
  type LostUse,
  dropGoneUses,
  endLeftWorks,
  endWork,
  endingWorks,
  holdsValues,
  isEnding,
  isWorkOver,
  lostUses,
  noteEnded,
  noteFound,
  noteLost,
} from './rows.ts';
import { operationAt } from './elsewhere.ts';
import { LOST, heldBack, isUnknown, scrubbed } from './scrub.ts';

type Content = ToolResult['content'];

/** So long after Xinu Host did not hear that a work is over, it is told again. */
const AGAIN_MS = 30_000;
const NOTICE = 'vault_lost';
const TOLD =
  'Xinu Host was started again while a login from your vault was in use here. What was read after that is held back, so this work stops short. Write here, and it goes on.';

export interface HeldParts {
  clock: Clock;
  log: Logger;
  store: () => Store;
  helper: () => Helper | null;
}

/**
 * What Xinu Host looks for in the results of a work (R-319): from the first value that the work is given until no run of it
 * is at work or waits. A task that the bot began and the run that tells of it belong to the same work.
 */
export class HeldValues {
  readonly #p: HeldParts;
  readonly #telling = new Map<string, Promise<boolean>>();
  #timer: { cancel(): void } | null = null;
  #isStopped = false;

  constructor(p: HeldParts) {
    this.#p = p;
  }

  /** In the transaction in which the last run of a work ends. */
  over(t: Tx, root: string): void {
    if (endWork(t, root)) openOf(t).afterCommit.push(() => void this.#tell(root));
    dropGoneUses(t);
  }
  /** At the start: what the last process did not get to. */
  begin(): void {
    const { store } = this.#p;
    store().tx((t) => {
      endLeftWorks(t);
      dropGoneUses(t);
    });
    this.#tellAll();
  }
  async stop(): Promise<void> {
    this.#isStopped = true;
    this.#timer?.cancel();
    await Promise.all(this.#telling.values());
  }

  #tellAll(): void {
    for (const root of this.#p.store().readTx(endingWorks)) void this.#tell(root);
  }
  /** False: Xinu Host has not heard it, and is told again. */
  #tell(root: string): Promise<boolean> {
    const going = this.#telling.get(root);
    if (going !== undefined) return going;
    const told = this.#forget(root).finally(() => this.#telling.delete(root));
    this.#telling.set(root, told);
    return told;
  }
  async #forget(root: string): Promise<boolean> {
    const { log, store } = this.#p;
    try {
      await this.#helper().call('vault.run_end', { run: root });
      store().tx((t) => {
        noteEnded(t, root);
        dropGoneUses(t);
      });
      return true;
    } catch (e) {
      log.error('vault.run_end', e);
      this.#later();
      return false;
    }
  }
  #later(): void {
    if (this.#isStopped || this.#timer !== null) return;
    this.#timer = this.#p.clock.setTimer(AGAIN_MS, () => {
      this.#timer = null;
      this.#tellAll();
    });
  }
  #helper(): Helper {
    const helper = this.#p.helper();
    if (helper === null) throw new XinuError('vault_unavailable', 'the vault on this Mac does not answer');
    return helper;
  }

  /**
   * Before a value is asked for. Xinu Host must have forgotten what the same root had before it went on, and must know what
   * this work has been given until now: else it would look for the new value alone. False: it does not answer.
   */
  async ready(root: string): Promise<boolean> {
    const { store } = this.#p;
    if (store().readTx((r) => isEnding(r, root)) && !(await this.#tell(root))) return false;
    if (!store().readTx((r) => holdsValues(r, { id: root, rootId: root }) && !isWorkOver(r, root)))
      return true;
    try {
      await this.#helper().call('vault.scrub', { run: root, texts: [] });
    } catch (e) {
      if (!isUnknown(e)) return false;
      this.#noteLost(root);
    }
    await this.#regain(root);
    return true;
  }
  /** The value itself. */
  async release(w: Wish, helper: Helper): Promise<Given> {
    const given = await askHost(helper, w);
    if ('refused' in given && given.isClear) return given;
    if ('fields' in given) {
      const { envelope, content, run } = w;
      const { place } = content.target as unknown as LostUse;
      const found = { item: envelope.item, version: envelope.version };
      this.#p.store().tx((t) => {
        noteFound(t, run, w.isHeld === true ? found : { ...found, place });
      });
    }
    await this.after(w.run);
    return given;
  }
  /** Xinu Host has just given something. When the work ended while it was on its way, it forgets that at once. */
  async after(root: string): Promise<void> {
    const { helper, log, store } = this.#p;
    if (!store().readTx((r) => isWorkOver(r, root))) return;
    await helper()
      ?.call('vault.run_end', { run: root })
      .catch((e: unknown) => {
        log.error('vault.run_end', e);
      });
  }

  holds = (run: { id: string; rootId: string }): boolean =>
    this.#p.store().readTx((r) => holdsValues(r, run));

  async scrub({ rootId: root }: { rootId: string }, content: Content): Promise<Content> {
    const { helper, store } = this.#p;
    const isLost = store().readTx((r) => lostUses(r, root).length > 0);
    if (!isLost) {
      const clean = await scrubbed(helper(), root, content);
      if (clean !== null) return clean;
      // Of a work that is over nothing is brought back.
      if (store().readTx((r) => isWorkOver(r, root))) return heldBack(content);
      this.#noteLost(root);
    }
    if (await this.#regain(root)) return (await scrubbed(helper(), root, content)) ?? heldBack(content);
    this.#sayLost(root);
    return heldBack(content, LOST);
  }

  #noteLost(root: string): void {
    this.#p.store().tx((t) => {
      noteLost(t, root);
    });
  }
  /**
   * Xinu Host takes back what it knew of this work before it was started again, where the owner's "Always" still opens it.
   * Nothing comes out for that. False: something is missing.
   */
  async #regain(root: string): Promise<boolean> {
    const { helper, store } = this.#p;
    for (const lost of store().readTx((r) => lostUses(r, root))) {
      const wish = store().readTx((r) => wishFor(r, root, lost));
      const host = helper();
      if (wish !== null && host !== null) await this.release(wish, host);
    }
    return store().readTx((r) => lostUses(r, root).length === 0);
  }
  /** Once in a work. */
  #sayLost(root: string): void {
    this.#p.store().tx((t) => {
      const run = findRun(t, root);
      const isSaid = t
        .prepare(
          "SELECT 1 FROM cards WHERE run_id = ? AND kind = 'notice' AND json_extract(body, '$.code') = ? LIMIT 1",
        )
        .get([root, NOTICE]);
      if (run === null || isSaid !== undefined) return;
      putNotice(t, { code: NOTICE, text: TOLD, threadId: run.threadId, runId: root });
    });
  }
}

/** The same use once more, by "Always" alone. Null: the owner would have to open it. */
function wishFor(r: Reader, root: string, lost: LostUse): Wish | null {
  const { item, version, place, bot } = lost;
  const run = readRun(r, lost.run);
  const row = r
    .prepare('SELECT envelope, host_wrap, fields FROM vault_versions WHERE item_id = ? AND version = ?')
    .get([item, version]);
  const wrap = row?.['host_wrap'];
  if (typeof wrap !== 'string' || lost.origin !== 'owner' || (place as { kind?: string }).kind === undefined)
    return null;
  if (!stillMay(r, { item, version }, run, true) || doubtOf(r, run) !== null) return null;
  const fields = (JSON.parse(String(row?.['fields'])) as { name: string }[])
    .map((f) => f.name)
    .filter((name) => name !== 'seed');
  const [tool, operation] = place.kind === 'site' ? ['sign_in', 'sign_in'] : ['vault', operationAt(place)];
  const content: ActionContent = {
    ...{ v: 1, tool, operation, bot, space: run.space, machine: 'host', binding: 0 },
    ...{ target: { item, version, fields, place: { ...place } }, payloadSha256: sha256Hex(PAYLOAD) },
  };
  return {
    ...{ content, payload: new TextEncoder().encode(PAYLOAD), origin: 'owner', isHeld: true },
    envelope: JSON.parse(String(row?.['envelope'])) as VaultEnvelope,
    hostWrap: JSON.parse(wrap) as VaultWrap,
    ...{ authority: undefined, wrap: null, run: root, root: readRun(r, root).bot },
  };
}
