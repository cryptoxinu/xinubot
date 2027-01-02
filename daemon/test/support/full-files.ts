import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Manifest } from '../../src/access/manifest.ts';
import { PRESENT } from '../../src/access/rows.ts';
import type { Quarantined } from '../../src/tools/files/outside.ts';
import type { Called } from '../../src/tools/types.ts';
import { OwnStores } from '../fakes/own-stores.ts';
import { words } from './core-tools.ts';
import type { AtWork } from './engine-start.ts';
import { manifests, onRow, turnOn, wireAccess } from './full-access.ts';
import { type Papers, papers } from './papers.ts';
import { ruleIds } from './policy-table.ts';

/** The manifest of this build, with the mailbox of a later lane. */
const WITH_MAIL: Manifest = {
  ...PRESENT,
  on: [...PRESENT.on, onRow('mail.trash', 'own', 'files.trash')],
};
const lists = manifests(WITH_MAIL);

export interface Full extends Papers {
  s: OwnStores;
  move: (w: AtWork, from: string, to: string) => Promise<Called>;
  trashAll: (w: AtWork, ...names: string[]) => Promise<Called>;
}
export async function full(
  t: TestContext,
  isOn = true,
  quarantined: Quarantined = () => Promise.resolve(false),
): Promise<Full> {
  let account = '';
  const s = new OwnStores(() => account);
  const x = await papers(t, {
    quarantined,
    wire(h) {
      wireAccess(h, lists);
      s.wire(h);
    },
  });
  account = x.p.mail;
  if (isOn) turnOn(x.p, [], WITH_MAIL);
  return Object.assign(x, {
    s,
    move: (w: AtWork, from: string, to: string) =>
      x.call(w, 'files_write', { op: 'move', from: x.path(from), to: x.path(to) }),
    trashAll: (w: AtWork, ...names: string[]) =>
      x.call(w, 'files_write', { op: 'trash', paths: names.map(x.path) }),
  });
}
/** One act in a run of its own. A few runs are at work at a time, so each ends. */
export async function alone(x: Full, act: (w: AtWork) => Promise<Called>): Promise<Called> {
  const w = await x.p.atWork({ mode: 'ask' });
  const c = await act(w);
  await w.end();
  return c;
}
export const textIn = (card: { body: JsonObject } | undefined): string => JSON.stringify(card?.body['text']);
export const text = (path: string): string => readFileSync(path, 'utf8');
export const rules = (x: Papers, c: Called): string[] => ruleIds(x.actionOf(c).decision);
export const isAsked = (c: Called): void => assert.equal(c.wait?.needs, 'approval', words(c));
