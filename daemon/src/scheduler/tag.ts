import { randomUUID } from 'node:crypto';
import type { Json } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { setMeta } from '../bots/home-log.ts';
import { type Reader, meta } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { type Automation, type AutomationId, fileOf, isTimed, nameOf } from './automation.ts';
import type { Parts } from './parts.ts';
import { type Stored, automationsWhere } from './rows.ts';

/** Of a row of `automations`, and of no other one ever. */
export const newOwnId = (): string => randomUUID().replaceAll('-', '');

/**
 * Which routine, and how it stands: what an app shows is named by this, and an act that brings another one does nothing
 * (CHANGES 1362). It is another one after every new version, every approval, an edit by hand, and when the routine was
 * removed and made anew under its name. It is opaque: an app sends back what it was given.
 */
export function tagOf(p: Pick<Parts, 'home'>, r: Reader, s: Stored): string {
  const text = p.home().view(r)?.read(fileOf(s)) ?? null;
  const parts = [s.ownId, s.version, s.approvedVersion, text === null ? null : sha256Hex(text)];
  return sha256Hex(JSON.stringify(parts)).slice(0, 32);
}

/** What would begin now, for a firing by hand: that version of that routine, by the right that it has. */
export const tappedOf = (s: Stored): string => JSON.stringify([s.ownId, s.approvedVersion, s.approvedDigest]);

/** What it is called, when it comes, what it may cost and how loudly it tells: none of this makes it other work. */
const BESIDE: ReadonlySet<string> = new Set([
  ...['name', 'why', 'provenance', 'priority', 'budget', 'model', 'models'],
  ...['missed', 'stopAfterResults', 'expiresAt', 'trigger', 'delivery'],
]);
/** That routine, and what it does. What its runs ask the owner is of this work and of no other. */
export function workOf(s: Pick<Stored, 'ownId'>, a: Automation): string {
  const does = Object.entries(a).filter(([k, v]) => !BESIDE.has(k) && v !== undefined);
  const { space } = a.delivery;
  const all = { ...Object.fromEntries(does), space, trigger: isTimed(a.trigger) ? null : a.trigger };
  return sha256Hex(`${s.ownId} ${canonicalJson(all as unknown as Json)}`);
}

/** No word of a routine that is gone stays behind with its number. */
const numberKey = (id: AutomationId): string => `automation_number:${sha256Hex(nameOf(id))}`;
/** The highest number that a routine of this name has had. One that is made anew goes on from there. */
export const lastNumber = (r: Reader, id: AutomationId): number => Number(meta(r, numberKey(id)) ?? 0);
export const keepNumber = (t: Tx, s: Stored, now: number): void =>
  setMeta(t, numberKey(s), String(Math.max(s.version, lastNumber(t, s))), now);
/** All of a bot that goes. Another one may come under its name. */
export function keepNumbers(t: Tx, bot: string, now: number): void {
  for (const s of automationsWhere(t, 'bot = ?', [bot])) keepNumber(t, s, now);
}
