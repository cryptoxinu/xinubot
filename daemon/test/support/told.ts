import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { LinkPlace } from '@xinu/proto';
import { waysIn } from '../../src/gateway/link.ts';
import type { EnrolAsked, LinkHost } from '../../src/gateway/ports.ts';
import type { GatewayOptions } from './fake-gateway.ts';
import { HOST_LINK } from './link-way.ts';
import { onEnd } from './on-end.ts';
import { type Paired, paired } from './paired.ts';

type List = Parameters<LinkHost['admit']>[0];

/** Xinu Host, which keeps the lists that it is given. */
export class Told implements LinkHost {
  readonly lists: List[] = [];
  fails = 0;
  /** It takes a list only when this is over. */
  holds: Promise<void> | null = null;
  async admit(list: List): Promise<void> {
    if (this.fails > 0) {
      this.fails -= 1;
      throw new Error('Xinu Host did not answer');
    }
    if (this.holds !== null) await this.holds;
    this.lists.push(list);
  }
  /** The offers that were to be dialled, by id. */
  readonly dialled: string[] = [];
  /** What it says of a new Mac: the way back when one answered there. */
  reaches: () => Promise<{ link?: LinkPlace }> = () => Promise.resolve({ link: HOST_LINK });
  dial({ offer }: EnrolAsked): Promise<{ link?: LinkPlace }> {
    this.dialled.push(offer.offerId);
    return this.reaches();
  }
  get last(): List | undefined {
    return this.lists.at(-1);
  }
}

/** A daemon with its ways in, a phone that is paired by its port, and the Xinu Host that starts the link. */
export const toldGateway = async (
  t: TestContext,
  o: GatewayOptions = {},
): Promise<Paired & { told: Told }> => {
  const told = new Told();
  const run = mkdtempSync(join(tmpdir(), 'xinu-run-'));
  onEnd(t, () => rmSync(run, { recursive: true, force: true }));
  const p = await paired(t, {
    ...{ listener: waysIn({ run, address: { port: 0 } }), wire: (h) => h.provide('linkHost', told) },
    ...o,
  });
  return { ...p, told };
};
