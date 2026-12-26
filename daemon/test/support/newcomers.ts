import assert from 'node:assert/strict';
import { type ClientRequest, request } from 'node:http';
import type { TestContext } from 'node:test';
import type { CardRecord } from '@xinu/proto';
import { type Paired, paired } from './paired.ts';
import type { ScriptedDevice } from './scripted-client.ts';

export type NoticeRecord = Extract<CardRecord, { kind: 'notice' }>;
export const NOT_ME = { action: 'not_me' };
export const ACK = { action: 'ack' };

export const inbox = async (d: ScriptedDevice): Promise<{ cards: NoticeRecord[]; badge: number }> => {
  const { cards, badge } = await d.call('GET', '/inbox');
  return {
    cards: (cards as unknown as CardRecord[]).filter((c): c is NoticeRecord => c.kind === 'notice'),
    badge: badge as number,
  };
};
/** The devices that this one is asked about. */
export const asked = async (d: ScriptedDevice): Promise<(string | undefined)[]> =>
  (await inbox(d)).cards.map((c) => c.body.device?.id);
export const cardOf = (p: Pick<Paired, 'g'>, about: Pick<ScriptedDevice, 'id'>): string => {
  const [row] = p.g.rows(
    "SELECT id FROM cards WHERE json_extract(body, '$.device.id') = ? ORDER BY rowid DESC LIMIT 1",
    about.id,
  );
  return String(row?.['id']);
};
export const cardState = (p: Paired, id: string): unknown[] => {
  const [row] = p.g.rows('SELECT state, resolved_by FROM cards WHERE id = ?', id);
  return [row?.['state'], row?.['resolved_by']];
};
export const isOut = async (d: ScriptedDevice, name = d.kind): Promise<void> =>
  assert.rejects(d.call('GET', '/inbox'), { code: 'device_revoked' }, name);
/** The owner says that a device is theirs, on one that was there before. The card waits for the first thread. */
export async function isTheirs(
  p: Pick<Paired, 'g' | 'phone'>,
  about: ScriptedDevice,
  by = p.phone,
): Promise<void> {
  if (cardOf(p, about) === 'undefined')
    await p.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  await by.answer(cardOf(p, about), ACK);
}
/** Another device lets this one in through its offer. */
export async function letIn(p: Paired, by: ScriptedDevice, kind: 'phone' | 'mac', name?: string) {
  const d = p.clients.device(kind);
  d.daemonPub = p.g.identity.publicKey;
  await by.enrol(d.offer({ approve: true, ...(name === undefined ? {} : { name }) }));
  await d.wait();
  await d.call('GET', '/inbox');
  return d;
}
export const withThread = async (t: TestContext, o: Parameters<typeof paired>[1] = {}): Promise<Paired> => {
  const p = await paired(t, o);
  p.g.thread();
  return p;
};

/** A signed request whose body comes in parts, as the test sends them. */
export interface Held {
  req: ClientRequest;
  /** The status, or null when the connection ended without an answer. */
  answer: Promise<number | null>;
}
export function held(d: ScriptedDevice, method: string, path: string, body: Uint8Array): Held {
  const full = `/v1${path}`;
  const headers = { ...d.headers(method, full, body), 'content-length': String(body.length) };
  const req = request({ host: '127.0.0.1', port: d.port, method, path: full, headers, agent: false });
  const answer = new Promise<number | null>((done) => {
    req.on('error', () => done(null));
    req.on('response', (res) => {
      res.resume();
      res.on('error', () => done(null));
      res.on('end', () => done(res.statusCode ?? 0));
    });
  });
  req.flushHeaders();
  return { req, answer };
}
