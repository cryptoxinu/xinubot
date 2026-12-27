import type { JsonObject } from '@xinu/proto';
import { EffectNotApplied } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Redactor } from '../ports.ts';
import { valuesIn } from '../vault/file-text.ts';
import type { Store, Tx } from '../store/index.ts';
import type { ActionFacts, ToolContext } from '../tools/types.ts';
import { HOME_SPACE, driverOf } from './accounts.ts';
import { noteUntried } from './adopting.ts';
import type { Description } from './describe/check.ts';
import { nearOf } from './describe/near.ts';
import {
  asSaid,
  calledOf,
  connectorFile,
  digestOf,
  fileOf,
  hostOf,
  isKept,
  keepOwn,
  ownDescription,
  ownFrom,
  requireRoom,
  saidIn,
  textOfOwn,
} from './describe/own.ts';
import { changedPart } from './values.ts';

/** More than this cannot be read on a card, so no yes to it counts. */
const MAX_SHOWN_BYTES = 64 * 1024;

export interface DescribingParts {
  store: () => Store;
  redactor: () => Pick<Redactor, 'redact' | 'isKept'>;
  /** Puts the file into `home/`, where the owner can read it. */
  copy: (t: Tx, slug: string, text: string) => void;
  /** Asks the home for this one thing. Without it there, alone and of a kind that may have one, nobody signs for it. */
  thingAtHome: (thing: string) => Promise<{ shown: string } | { why: string }>;
}
interface Aim extends JsonObject {
  slug: string;
  name: string;
  /** Where the key goes, by itself. */
  host: string;
  digest: string;
}

const AT_HOME = ` For one thing in his home instead of a maker's host: origin is "near:" and the key of that thing from op find (near:wled:aabbccddeeff), no key when it asks for none, each "", id a pointer into its answer; never write an address, a port or a host, and never ask for the key or password of an account.`;

/**
 * The form of a description, for a model that writes one. The check says of each fault where it is. `isNearOpen`: whether
 * one for a thing at home can be signed here. Where it cannot, no bot is taught to write one.
 */
export const descriptionForm = (isNearOpen: boolean): JsonObject => ({
  type: 'object',
  description: `Only what the documents of the maker say, for an interface with one key and one https host. {v: 1, slug: "own_...", name, origin: "https://host", key: {label, removeBy: "where he deletes it", header, value: "Bearer {key}"}, things: {request: {method: "GET", path}, each: pointer to the list, id, name, model?, room?: pointers inside of an entry, kind: light|plug|switch|blind|speaker|fan|vacuum|thermostat|sensor, answers?: {at, is: [values]}}, abilities: {power: {set: {method, path: "/x/{thing}", body?: {on: "{value}"}}, slots: {value: {is: {on: true, off: false}}}, answer?: {at, is: {word: "confirmed"|"sent"|"no_answer"|"refused"}}, read: {at, is?: {"true": "on", "false": "off"}, times?}}}}. Pointers are RFC 6901. A slot takes a table (is) or a factor (times), and of: a field of the value. No lock, door, alarm or camera.${isNearOpen ? AT_HOME : ''}`,
});

/** A connector that a bot has written (rule 69). Code checks it, the owner signs what code says of it, and nothing runs. */
export class Describing {
  readonly #p: DescribingParts;

  constructor(p: DescribingParts) {
    this.#p = p;
  }

  async facts(
    args: { description: JsonObject },
    { space }: Pick<ToolContext, 'space'>,
  ): Promise<ActionFacts> {
    if (space !== HOME_SPACE)
      throw new XinuError('policy_blocked', 'the house is the matter of a chat in the personal space');
    const d = ownDescription(args.description);
    this.#p.store().readTx((r) => requireRoom(r, d));
    const said = await this.#saidOf(d);
    const isThere = this.#p.store().readTx((r) => isKept(r, d.slug, digestOf(d, said)));
    if (isThere)
      throw new XinuError(
        'conflict',
        'this very connector is there already: offer it with connections.offer',
      );
    const text = textOfOwn(d, said);
    // It is read again from what was signed. A text that would not come back asks nobody.
    ownFrom(text);
    // What is signed is what is kept, and a key belongs on the form. `home/` reads the copy more strictly than a chat is
    // read, and what it would refuse is not signed either.
    const redactor = this.#p.redactor();
    const isClean = redactor.redact(text, 'store', { thread: null }).text === text;
    if (!isClean || valuesIn(redactor, connectorFile(d.slug), fileOf(d)).length > 0)
      throw new XinuError(
        'invalid_argument',
        'a description holds no secret: the owner types the key on the form',
      );
    const payload = new TextEncoder().encode(text);
    if (payload.byteLength > MAX_SHOWN_BYTES)
      throw new XinuError('invalid_argument', 'the description is too long to be shown on a card');
    const target: Aim = { slug: d.slug, name: calledOf(d), host: hostOf(d), digest: digestOf(d, said) };
    return { subject: null, risks: ['install_extension'], target, account: null, machine: 'host', payload };
  }

  /** What the thing calls itself. Nothing for a maker on the internet. */
  async #saidOf(d: Description): Promise<string> {
    const thing = nearOf(d);
    if (thing === null) return '';
    const found = await this.#p.thingAtHome(thing);
    if ('why' in found) throw new XinuError('unsupported', found.why);
    return found.shown;
  }

  /** Keeps what the owner has signed, to the letter. Nothing is asked of the maker before his key is on the form. */
  async keep({ key, approved, clock }: ToolContext): Promise<Description> {
    if (key === undefined || approved === undefined) throw new EffectNotApplied();
    const text = new TextDecoder().decode(approved.payload);
    const [d, said] = [ownFrom(text), saidIn(text)];
    // What is kept is what was signed, to the letter. A card of an older version asks once more.
    if (textOfOwn(d, said) !== text) throw new EffectNotApplied();
    // The card may have been open for long. The thing can have gone since, or be one of two.
    if (asSaid(await this.#saidOf(d)) !== said)
      throw new XinuError(
        'conflict',
        'the thing calls itself something else than when this was described: describe it again, and the owner is asked anew',
      );
    this.#p.store().tx((t) => {
      const signed = t
        .prepare(
          "SELECT 1 AS n FROM approvals WHERE action_id = ? AND decision <> 'deny' AND signature IS NOT NULL",
        )
        .get([key]);
      if (signed === undefined) throw new EffectNotApplied();
      // Two chats can have asked for the same. The second yes changes nothing, so what he has tried still holds.
      const isAnother = !isKept(t, d.slug, digestOf(d, said));
      keepOwn(t, d, { action: key, now: clock.now(), said });
      const parts = isAnother ? noteUntried(t, driverOf(d)) : [];
      if (parts.length > 0) changedPart(t, ...parts);
      this.#p.copy(t, d.slug, fileOf(d));
    });
    return d;
  }

  wasKept(target: JsonObject): 'applied' | 'not_applied' {
    const { slug, digest } = target as Aim;
    return this.#p.store().readTx((r) => isKept(r, slug, digest)) ? 'applied' : 'not_applied';
  }
}
