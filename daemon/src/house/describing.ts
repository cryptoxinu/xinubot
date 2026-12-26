import type { JsonObject } from '@xinu/proto';
import { EffectNotApplied } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Redactor } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { ActionFacts, ToolContext } from '../tools/types.ts';
import { driverOf } from './accounts.ts';
import { noteUntried } from './adopting.ts';
import type { Description } from './describe/check.ts';
import {
  calledOf,
  digestOf,
  isKept,
  keepOwn,
  ownDescription,
  ownFrom,
  requireRoom,
  textOfOwn,
} from './describe/own.ts';
import { changedPart } from './values.ts';

export interface DescribingParts {
  store: () => Store;
  redactor: () => Pick<Redactor, 'redact'>;
  /** Puts the file into `home/`, where the owner can read it. */
  copy: (t: Tx, slug: string, text: string) => void;
}
interface Aim extends JsonObject {
  slug: string;
  name: string;
  digest: string;
}

/** The form of a description, for a model that writes one. The check says of each fault where it is. */
export const DESCRIPTION = {
  type: 'object',
  description: `Only what the documents of the maker say, for an interface with one key and one https host. {v: 1, slug: "own_...", name, origin: "https://host", key: {label, removeBy: "where he deletes it", header, value: "Bearer {key}"}, things: {request: {method: "GET", path}, each: pointer to the list, id, name, model?, room?: pointers inside of an entry, kind: light|plug|switch|blind|speaker|fan|vacuum|thermostat|sensor, answers?: {at, is: [values]}}, abilities: {power: {set: {method, path: "/x/{thing}", body?: {on: "{value}"}}, slots: {value: {is: {on: true, off: false}}}, answer?: {at, is: {word: "confirmed"|"sent"|"no_answer"|"refused"}}, read: {at, is?: {"true": "on", "false": "off"}, times?}}}}. Pointers are RFC 6901. A slot takes a table (is) or a factor (times), and of: a field of the value. No lock, door, alarm or camera.`,
};

/** A connector that a bot has written (rule 69). Code checks it, the owner signs what code says of it, and nothing runs. */
export class Describing {
  readonly #p: DescribingParts;

  constructor(p: DescribingParts) {
    this.#p = p;
  }

  facts(args: { description: JsonObject }): ActionFacts {
    const d = ownDescription(args.description);
    this.#p.store().readTx((r) => requireRoom(r, d));
    const text = textOfOwn(d);
    // What is signed is what is kept, and a key belongs on the form.
    if (this.#p.redactor().redact(text, 'store', { thread: null }).text !== text)
      throw new XinuError(
        'invalid_argument',
        'a description holds no secret: the owner types the key on the form',
      );
    const target: Aim = { slug: d.slug, name: calledOf(d), digest: digestOf(d) };
    const payload = new TextEncoder().encode(text);
    return { subject: null, risks: ['install_extension'], target, account: null, machine: 'host', payload };
  }

  /** Keeps what the owner has signed, to the letter. Nothing is asked of the maker before his key is on the form. */
  keep({ key, approved, clock }: ToolContext): Description {
    if (key === undefined || approved === undefined) throw new EffectNotApplied();
    const d = ownFrom(new TextDecoder().decode(approved.payload));
    this.#p.store().tx((t) => {
      const signed = t
        .prepare(
          "SELECT 1 AS n FROM approvals WHERE action_id = ? AND decision <> 'deny' AND signature IS NOT NULL",
        )
        .get([key]);
      if (signed === undefined) throw new EffectNotApplied();
      keepOwn(t, d, { action: key, now: clock.now() });
      const parts = noteUntried(t, driverOf(d));
      if (parts.length > 0) changedPart(t, ...parts);
      this.#p.copy(t, d.slug, `${JSON.stringify(d, null, 2)}\n`);
    });
    return d;
  }

  wasKept(target: JsonObject): 'applied' | 'not_applied' {
    const { slug, digest } = target as Aim;
    return this.#p.store().readTx((r) => isKept(r, slug, digest)) ? 'applied' : 'not_applied';
  }
}
