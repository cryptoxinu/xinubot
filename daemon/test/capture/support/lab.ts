import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { todayOf } from '../../../src/capture/entry.ts';
import { type CaptureOptions, captureModule } from '../../../src/capture/module.ts';
import { moneyModule } from '../../../src/money/module.ts';
import { textOf } from '../../../src/trackers/types.ts';
import { DEVICE } from '../../support/temp-store.ts';
import { asksJudge } from '../../support/loop-lab.ts';
import { type TrackerLab, trackerLab } from '../../trackers/support/lab.ts';

export const RUNS = `
fields:
  - { name: date, type: date }
  - { name: distance, type: number }
  - { name: ref, type: text }
key: [ref]
writers: [primary]
capture:
  - { words: ['ran|run|jogged'], slots: [{ field: distance, type: number, unit: km }] }
`;
/** What a model gives for "Ran 5k" when no tracker is there. */
export const FIRST: JsonObject = {
  ...{ op: 'define', collection: 'runs', fields: [{ name: 'distance', type: 'number' }] },
  row: { distance: 5 },
  capture: [{ words: ['ran|jogged'], slots: [{ field: 'distance', type: 'number', unit: 'km' }] }],
};

export interface CaptureLab extends TrackerLab {
  /** The owner says it, and no answer of a model is prepared. Gives how many requests there were. */
  hears(threadId: string, text: string): Promise<number>;
  /** The lines of the notices that stand open, the oldest first. */
  lines(code?: string): string[];
  /** The rows that are there, without their marks. */
  data(collection?: string): JsonObject[];
  requests(): number;
  /** The owner answers the open question. */
  picks(option: string): Promise<void>;
}
/** The day of the owner, by the clock of the test. */
export const today = (x: Pick<CaptureLab, 'store' | 'clock'>): string =>
  x.store.readTx((r) => todayOf(r, x.clock));
export async function captureLab(t: TestContext, o: CaptureOptions = {}): Promise<CaptureLab> {
  const x = (await trackerLab(t, { modules: [moneyModule(), captureModule(o)] })) as CaptureLab;
  for (const part of ['money', 'capture'])
    assert.equal(await x.h.need(part), 'ready', x.f.lines.slice(-5).join('\n'));
  x.requests = () => x.asked.filter((r) => r.output === undefined && !asksJudge(r)).length;
  x.hears = async (threadId, text) => {
    const from = x.requests();
    const run = await x.ask(threadId, text);
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-4).join('\n'));
    await x.wait(1);
    return x.requests() - from;
  };
  x.lines = (code = 'tracker_entry') =>
    x.openCards('notice').flatMap(({ body }) => (body['code'] === code ? [textOf(body['text'])] : []));
  x.data = (collection = 'runs') =>
    x
      .records(collection)
      .filter((r) => r.deletedAt === null)
      .map(({ data }) => {
        const { ref, ...rest } = data;
        assert.equal(typeof ref, 'string');
        return rest;
      });
  x.picks = async (option) => {
    const [card] = x.openCards('question');
    assert.ok(card);
    x.tx((tx) => {
      tx.updateCard(card.id, {
        ...{ state: 'resolved', resolvedBy: DEVICE, body: { ...card.body, answer: option } as never },
      });
    });
    await x.wait(1);
  };
  return x;
}
