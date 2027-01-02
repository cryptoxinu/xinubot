import type { Json, JsonObject, ModelEffort } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { type ModelRole, type OwnChoice, type Routing, ownModels, routingOf } from '../bots/bot-file.ts';
import type { HomeRepo } from '../bots/home-repo.ts';
import {
  type PartChange,
  modelPart,
  sameOf,
  withModels,
  withPartBack,
  withRouting,
} from '../bots/model-part.ts';
import type { Roster } from '../bots/roster.ts';
import { providersOf } from '../bots/space-files.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { EFFORTS, type ModelRef } from '../models/types.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import type { Clock } from '../ports.ts';
import { threadUpdated } from '../runtime/session.ts';
import { type Tx, openOf } from '../store/index.ts';
import { HEADROOM_PCT } from './balanced.ts';
import { sameModel } from './labels.ts';
import { AUTOMATIC, type Place, type Role, type Selection } from './types.ts';

/** What stands at a place. `writing`: the switch of a talk to the model for writing (`PUT /threads/{id}/model`). */
export type Stored = Selection | 'writing' | null;
export type ReadPlace = (p: Place) => Stored;
/** One place, as it was and as it became. */
export interface Step extends Place {
  before: Stored;
  after: Stored;
  /** Of a bot: the part `model` of its file, so that all of it comes back, its spare models and comments too. */
  part?: PartChange;
  /** The agent that the bot is kept to (R-736), in the place of a choice for its role. */
  routing?: { before: Routing; after: Routing };
}
/** A choice to write. `back`: it is taken back, and the file of the bot gets what stood there. */
export type Written = Place & { choice: Stored; back?: PartChange };

/** So long a choice waits for its message. A device keeps one for two days that it could not send. */
const MESSAGE_WAITS_MS = 3 * 24 * 60 * 60_000;
const IN_BOT: Readonly<Record<Role, ModelRole>> = {
  ...{ talk: 'primary', write_out: 'writing', background: 'background', vision: 'vision' },
};
const fileOf = (slug: string): string => `bots/${slug}/BOT.yaml`;

const ownOf = (s: Selection | null): OwnChoice | null =>
  s === null
    ? null
    : {
        ...{ refs: s.refs, balanced: s.mode === 'balanced' ? (s.headroomPct ?? HEADROOM_PCT) : null },
        ...(s.effort === undefined ? {} : { effort: s.effort }),
        ...(s.mode === 'automatic' ? { automatic: true as const } : {}),
      };
function selectionOf({ refs, balanced, automatic, effort }: OwnChoice): Selection {
  if (automatic === true) return AUTOMATIC;
  if (balanced !== null) return { refs, mode: 'balanced', headroomPct: balanced };
  return { refs, mode: 'fixed', ...(effort === undefined ? {} : { effort }) };
}

/** One model of a choice for a space, in the entry of its provider. */
interface InEntry {
  model: string;
  profile?: string;
  /** Where it stands in the order, from 0. */
  place: number;
  /** The share to keep free when they take turns. */
  balanced?: number;
  effort?: ModelEffort;
}
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
/** In the place of its models, for a role that is left to Automatic. */
const LEFT = 'automatic';
const isLeft = (value: JsonObject, role: Role): boolean =>
  isObject(value['chosen']) && value['chosen'][role] === LEFT;
/** `chosen` of an entry. The owner signs it, and what does not have this form names nothing. */
const chosenIn = (value: Json, role: Role): InEntry[] => {
  const all = isObject(value) && isObject(value['chosen']) ? value['chosen'][role] : undefined;
  return (Array.isArray(all) ? all : []).flatMap((m): InEntry[] => {
    if (!isObject(m) || typeof m['model'] !== 'string' || typeof m['place'] !== 'number') return [];
    const { model, profile, place, balanced } = m;
    const effort = EFFORTS.find((e) => e === m['effort']);
    return [
      {
        ...{ model, place },
        ...(typeof profile === 'string' ? { profile } : {}),
        ...(typeof balanced === 'number' ? { balanced } : {}),
        ...(effort === undefined || effort === 'minimal' ? {} : { effort }),
      },
    ];
  });
};

export interface PlacesParts {
  wake?: () => void;
  clock: Clock;
  home: () => HomeRepo | null;
  roster: () => Roster | null;
}

/**
 * Where the owner's choices stand, one place for each: a message, a talk and everyone in rows of this lane, a bot in its
 * own file (L11), and a space in the entries of its providers that the owner signed (R-148).
 */
export class Places {
  readonly #o: PlacesParts;

  constructor(o: PlacesParts) {
    this.#o = o;
  }

  read(r: Reader, { scope, id, role }: Place): Stored {
    if (scope === 'bot') {
      const own = this.#o.roster()?.find(r, id)?.file?.model;
      const choice = own === undefined ? null : ownModels(own, IN_BOT[role]);
      return choice === null ? null : selectionOf(choice);
    }
    if (scope === 'space') return ofSpace(r, id, role);
    const row = r
      .prepare('SELECT choice FROM model_choices WHERE scope_kind = ? AND scope_id = ? AND role = ?')
      .get([scope, id, role]);
    if (row !== undefined) return JSON.parse(String(row['choice'])) as Selection;
    const isWriting =
      scope === 'thread' &&
      role === 'talk' &&
      r.prepare("SELECT 1 AS n FROM threads WHERE id = ? AND model_choice = 'writing'").get([id]) !==
        undefined;
    return isWriting ? 'writing' : null;
  }

  /**
   * Whether what a change made of this place is still there. In the file of a bot its spare models count too, although
   * without a first one they are no choice.
   */
  stands(t: Tx, { after, part, routing, ...place }: Step): boolean {
    if (routing !== undefined)
      return canonicalJson(this.routing(t, place.id) as Json) === canonicalJson(routing.after as Json);
    if (canonicalJson(this.read(t, place) as Json) !== canonicalJson(after as Json)) return false;
    if (place.scope !== 'bot' || part === undefined) return true;
    const text = this.#o.home()?.view(t)?.read(fileOf(place.id)) ?? null;
    return text !== null && sameOf(IN_BOT[place.role], modelPart(text), part.after);
  }

  /** What was chosen for the newest of these messages that has a choice. */
  ofMessages(r: Reader, ids: readonly string[], role: Role): Selection | null {
    const row = r
      .prepare(
        `SELECT c.choice FROM model_choices c JOIN messages m
           ON m.device_id = substr(c.scope_id, 1, 30) AND m.client_op_id = substr(c.scope_id, 32)
         JOIN devices d ON d.id = m.device_id AND d.disowned_at IS NULL
         WHERE c.scope_kind = 'message' AND c.role = ? AND m.role = 'owner'
           AND m.id IN (SELECT value FROM json_each(?)) ORDER BY m.n DESC LIMIT 1`,
      )
      .get([role, JSON.stringify(ids)]);
    return row === undefined ? null : (JSON.parse(String(row['choice'])) as Selection);
  }

  /**
   * Puts these choices in their places, those of all bots in one commit, and says what became of the file of each bot.
   * A space is signed instead (`ofSpaceItems`).
   */
  write(t: Tx, all: readonly Written[], deviceId: string): Map<string, PartChange> {
    const now = this.#o.clock.now();
    for (const { scope, id, role, choice } of all) {
      if (scope === 'space') throw new XinuError('needs_approval', 'the choice for a space is signed');
      if (scope === 'bot') continue;
      if (scope === 'thread' && role === 'talk') {
        const wanted = choice === 'writing' ? 'writing' : null;
        const { changes } = t
          .prepare('UPDATE threads SET model_choice = ? WHERE id = ? AND model_choice IS NOT ?')
          .run([wanted, id, wanted]);
        if (Number(changes) > 0) threadUpdated(t, id);
      }
      if (choice === null || choice === 'writing')
        t.prepare('DELETE FROM model_choices WHERE scope_kind = ? AND scope_id = ? AND role = ?').run([
          ...[scope, id, role],
        ]);
      else
        t.prepare(
          `INSERT INTO model_choices (scope_kind, scope_id, role, choice, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (scope_kind, scope_id, role)
           DO UPDATE SET choice = excluded.choice, updated_at = excluded.updated_at`,
        ).run([scope, id, role, JSON.stringify(choice), now, now]);
    }
    if (this.#o.wake !== undefined) openOf(t).afterCommit.push(this.#o.wake);
    // One for a message that was never sent, or whose run is long over.
    t.prepare("DELETE FROM model_choices WHERE scope_kind = 'message' AND updated_at < ?").run([
      now - MESSAGE_WAITS_MS,
    ]);
    return this.#writeBots(
      t,
      all.filter((c) => c.scope === 'bot'),
      deviceId,
    );
  }

  /** The agent that a bot is kept to, and how it goes about its work. */
  routing(r: Reader, bot: string): Routing {
    const own = this.#o.roster()?.find(r, bot)?.file?.model;
    return own === undefined ? {} : routingOf(own);
  }
  writeRouting(t: Tx, bot: string, routing: Routing, deviceId: string): void {
    const { home, view } = this.#home(t);
    const before = view.read(fileOf(bot));
    if (before === null) throw new XinuError('not_found', 'there is no such bot', { bot });
    const files = [{ path: fileOf(bot), text: withRouting(before, routing) }];
    home.commitIn(t, { verb: 'edit', files, actor: { kind: 'owner', deviceId }, origin: 'owner' });
    if (this.#o.wake !== undefined) openOf(t).afterCommit.push(this.#o.wake);
  }

  #home(t: Tx) {
    const home = this.#o.home();
    const view = home?.view(t) ?? null;
    if (home === null || view === null)
      throw new XinuError('conflict', 'the first files are being made', { reason: 'starting' });
    return { home, view };
  }
  #writeBots(t: Tx, all: readonly Written[], deviceId: string): Map<string, PartChange> {
    if (all.length === 0) return new Map();
    const { home, view } = this.#home(t);
    const written = all.map(({ id, role, choice, back }) => {
      const before = view.read(fileOf(id));
      if (before === null) throw new XinuError('not_found', 'there is no such bot', { bot: id });
      const own = IN_BOT[role];
      const text =
        back === undefined
          ? withModels(before, own, ownOf(choice === 'writing' ? null : choice))
          : withPartBack(before, own, back);
      return { id, text, part: { before: modelPart(before), after: modelPart(text) } };
    });
    const files = written.map(({ id, text }) => ({ path: fileOf(id), text }));
    home.commitIn(t, { verb: 'edit', files, actor: { kind: 'owner', deviceId }, origin: 'owner' });
    return new Map(written.map(({ id, part }) => [id, part]));
  }

  /** What the owner signs so that a space has this choice: its entries, each with its part of it. */
  ofSpaceItems(r: Reader, space: string, role: Role, choice: Selection | null): Json[] {
    const entries = signedEntries(r, space);
    const parts = new Map<string, InEntry[] | typeof LEFT>();
    if (choice?.mode === 'automatic') {
      const [first] = entries;
      if (first === undefined)
        throw new XinuError('provider_not_allowed', `${space} has allowed no model yet`, { space });
      parts.set(first.slug, LEFT);
    }
    for (const [place, ref] of (choice?.refs ?? []).entries()) {
      const own = entries.find(({ slug, value }) => slug === ref.provider && names(value, ref));
      if (own === undefined)
        throw new XinuError('provider_not_allowed', `${space} has not allowed ${ref.model}`, { space });
      const balanced = choice === null ? null : (ownOf(choice)?.balanced ?? null);
      const { model, profile } = ref;
      const part = {
        ...{ model, place },
        ...(profile === undefined ? {} : { profile }),
        ...(balanced === null ? {} : { balanced }),
        ...(choice?.effort === undefined ? {} : { effort: choice.effort }),
      };
      const there = parts.get(own.slug);
      parts.set(own.slug, [...(Array.isArray(there) ? there : []), part]);
    }
    return entries.flatMap(({ slug, value }): Json[] => {
      const before = isObject(value['chosen']) ? value['chosen'] : {};
      const { [role]: had, ...others } = before;
      const part = parts.get(slug) as Json | undefined;
      if (JSON.stringify(had) === JSON.stringify(part)) return [];
      const chosen = { ...others, ...(part === undefined ? {} : { [role]: part }) };
      return [{ kind: 'provider_entry', key: `${space}/${slug}`, value: { ...value, chosen } }];
    });
  }
}

/** The entries of model providers that the owner signed for a space. */
function signedEntries(r: Reader, space: string): { slug: string; value: JsonObject }[] {
  const signed = new Set(
    itemsInForce(r, 'provider_entry').flatMap((i) => (i.trust === 'in_force' ? [i.key] : [])),
  );
  return providersOf(r, space).flatMap(({ slug, value }) =>
    signed.has(`${space}/${slug}`) && isObject(value) && value['kind'] === 'model' ? [{ slug, value }] : [],
  );
}
/** By its name, or as one of all that a sign-in offers. Whether that covers it was asked before (`checkChoice`). */
const names = (value: JsonObject, ref: ModelRef): boolean =>
  isObject(value['everyModel']) ||
  (Array.isArray(value['models']) &&
    value['models'].some(
      (m) =>
        isObject(m) &&
        typeof m['model'] === 'string' &&
        sameModel({ provider: ref.provider, model: m['model'] }, ref),
    ));

function ofSpace(r: Reader, space: string, role: Role): Selection | null {
  const entries = signedEntries(r, space);
  if (entries.some(({ value }) => isLeft(value, role))) return AUTOMATIC;
  const all = entries
    .flatMap(({ slug, value }) => chosenIn(value, role).map((m) => ({ slug, ...m })))
    .sort((a, b) => a.place - b.place);
  if (all.length === 0) return null;
  const refs = all.map(({ slug, model, profile }) => ({
    ...{ provider: slug, model },
    ...(profile === undefined ? {} : { profile }),
  }));
  const share = all.find((m) => m.balanced !== undefined)?.balanced ?? null;
  const effort = all[0]?.effort;
  return selectionOf({ refs, balanced: share, ...(effort === undefined ? {} : { effort }) });
}
