import type { Json, ModelPickerChange } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Only, Routing } from '../bots/bot-file.ts';
import type { PartChange } from '../bots/model-part.ts';
import type { Bot, Roster } from '../bots/roster.ts';
import type { Reader } from '../engine/rows.ts';
import type { Disowned } from '../gateway/ports.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { ModelControl, ModelRef } from '../models/types.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import type { Clock } from '../ports.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import type { Row, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { type AgentParts, checkRouting, notOfAgent } from './agents.ts';
import { checkChoice, messageAt, threadAt, tidy } from './check.ts';
import { LASTING, reasonOf, signInNames } from './labels.ts';
import type { Places, ReadPlace, Step, Stored } from './places.ts';
import type { Resolver } from './resolver.ts';
import type { Layer, Place, Role, Selection } from './types.ts';

/** What a bot has in a space now, and would have. */
export interface Line {
  bot: string;
  name: string;
  space: string;
  /** The first model of what counts there; null: none. */
  from: string | null;
  to: string | null;
  /** A choice of its own still counts. */
  keeps?: 'bot' | 'space';
  /** Why the new one could not be used there. `to` is then the one that stands in for it. */
  blocked?: string;
}
export interface Preview {
  id: string;
  digest: string;
  lines: Line[];
  /** Talks that have a choice of their own and go on with it. */
  talks: number;
}
interface AskedOfAll {
  role: Role;
  /** Null: that there is none for everyone, so that each space has what it is set up with. */
  choice: Selection | null;
  /** Bots with a choice of their own go on with it. */
  keepPerBot: boolean;
}

/** What is left out stays as it is. `only` null: any agent again. */
export interface RoutingChange {
  only?: Only | null | undefined;
  elsewhere?: boolean | undefined;
  efficient?: boolean | undefined;
}

export interface ChangesParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  places: Places;
  resolver: Resolver;
  roster: () => Roster | null;
  control: () => ModelControl;
  policy: () => Pick<PolicyChanges, 'stage'>;
  facts: AgentParts['facts'];
}

const DAY_MS = 24 * 60 * 60_000;
/** So many changes can be taken back. */
const KEPT = 50;
const same = (a: Stored, b: Stored): boolean => canonicalJson(a as Json) === canonicalJson(b as Json);
const stale = (why: string): XinuError => new XinuError('conflict', why, { reason: 'changed' });

/**
 * Every change of a choice, each with a way back that the daemon holds. One for everyone is shown first, and is put in
 * force only as it was shown.
 */
export class Changes {
  readonly #o: ChangesParts;

  constructor(o: ChangesParts) {
    this.#o = o;
  }

  /** `changeId` takes it back. `pendingId`: it is for a space, and holds once the owner has signed it. */
  set(
    t: Tx,
    place: Place,
    wanted: Selection | null,
    c: { deviceId: string; threadId?: string },
  ): { changeId?: string; pendingId?: string } {
    const { places } = this.#o;
    const choice = wanted === null ? null : tidy(wanted);
    if (choice !== null) checkChoice(t, this.#checks(), place, choice);
    this.#checkAgent(t, place, choice);
    if (place.scope === 'message' && messageAt(t, place.id)?.isTaken === true)
      throw new XinuError('conflict', 'a model is at work on this message already', { reason: 'taken' });
    if (place.scope === 'space') {
      const items = places.ofSpaceItems(t, place.id, place.role, choice);
      return items.length === 0 ? {} : { pendingId: this.#o.policy().stage(t, items, c.deviceId).pendingId };
    }
    const before = places.read(t, place);
    if (same(before, choice)) return {};
    const steps = withParts(
      [{ ...place, before, after: choice }],
      places.write(t, [{ ...place, choice }], c.deviceId),
    );
    const id = this.#keep(t, 'applied', place, { choice }, steps, c);
    return { changeId: id };
  }

  /** Keeps a bot to an agent, or lets it go, and says how sparing it is (R-736). The same way back as for any choice. */
  setRouting(t: Tx, bot: string, wanted: RoutingChange, c: { deviceId: string }): { changeId?: string } {
    const { places } = this.#o;
    const before = places.routing(t, bot);
    const only = wanted.only === undefined ? before.only : (wanted.only ?? undefined);
    const after: Routing = {
      ...(only === undefined ? {} : { only }),
      // Without an agent there is nobody to stand in for.
      ...(only !== undefined && (wanted.elsewhere ?? before.elsewhere) === true ? { elsewhere: true } : {}),
      ...((wanted.efficient ?? before.efficient) === true ? { efficient: true } : {}),
    };
    const isNew =
      canonicalJson((after.only ?? null) as Json) !== canonicalJson((before.only ?? null) as Json);
    checkRouting(t, this.#agents(), bot, isNew ? after : {});
    if (canonicalJson(before as Json) === canonicalJson(after as Json)) return {};
    places.writeRouting(t, bot, after, c.deviceId);
    const place: Place = { scope: 'bot', id: bot, role: 'talk' };
    const step: Step = { ...place, before: null, after: null, routing: { before, after } };
    return { changeId: this.#keep(t, 'applied', place, { routing: after }, [step], c) };
  }

  /** What a change for everyone would do. Nothing is changed yet. */
  preview(t: Tx, asked: AskedOfAll, threadId?: string): Preview {
    const { role, keepPerBot } = asked;
    const choice = asked.choice === null ? null : tidy(asked.choice);
    const everyone: Place = { scope: 'everyone', id: '', role };
    if (choice !== null) checkChoice(t, this.#checks(), everyone, choice);
    const seen = this.#look(t, { role, choice, keepPerBot }, threadId);
    const id = this.#keep(t, 'shown', everyone, { choice, keepPerBot }, [], { threadId }, seen.digest);
    return { id, digest: seen.digest, lines: seen.lines, talks: this.#talks(t, role, threadId) };
  }

  /** Puts a change in force that was shown. `conflict`: a bot, a choice or a model is not as it was. */
  apply(t: Tx, id: string, digest: string, deviceId: string): { changeId: string; lines: Line[] } {
    const row = this.#row(t, id);
    if (row.state !== 'shown') throw stale('this change was made already');
    const asked = { role: row.role, ...row.asked };
    const seen = this.#look(t, asked, row.threadId);
    if (row.digest !== digest || seen.digest !== digest)
      throw stale('something has changed since this was shown');
    if (asked.choice !== null)
      checkChoice(t, this.#checks(), { scope: 'everyone', id: '', role: row.role }, asked.choice);
    const parts = this.#o.places.write(
      t,
      seen.steps.map(({ after, ...place }) => ({ ...place, choice: after })),
      deviceId,
    );
    t.prepare(
      "UPDATE model_changes SET state = 'applied', steps = ?, device_id = ?, updated_at = ? WHERE id = ?",
    ).run([...[JSON.stringify(withParts(seen.steps, parts)), deviceId, this.#o.clock.now(), id]]);
    return { changeId: id, lines: seen.lines };
  }

  /** Takes a change back, once. `left`: the bots whose choice has been changed again since, which keep that one. */
  undo(t: Tx, id: string, deviceId: string): { left: string[] } {
    const { places } = this.#o;
    const row = this.#row(t, id);
    if (row.state !== 'applied')
      throw stale(row.state === 'undone' ? 'this was taken back already' : 'this was never put in force');
    const stands = (s: Step): boolean =>
      (s.scope !== 'bot' || (this.#o.roster()?.find(t, s.id) ?? null) !== null) && places.stands(t, s);
    const [main, ...others] = row.steps;
    if (main === undefined || !stands(main)) throw stale('this has been changed again since');
    const back = [main, ...others.filter(stands)];
    for (const { id: bot, routing } of back)
      if (routing !== undefined) places.writeRouting(t, bot, routing.before, deviceId);
    places.write(
      t,
      back
        .flatMap(({ routing, ...s }) => (routing === undefined ? [s] : []))
        .map(({ before, scope, id: of, role, part }) => ({
          ...{ scope, id: of, role, choice: before },
          ...(part === undefined ? {} : { back: part }),
        })),
      deviceId,
    );
    // From here on it is the act of whoever took it back, but for one's own.
    t.prepare(
      `UPDATE model_changes SET state = 'undone', device_id = iif(device_id IS ?1, NULL, ?1), updated_at = ?2
       WHERE id = ?3`,
    ).run([deviceId, this.#o.clock.now(), id]);
    return { left: others.filter((s) => s.scope === 'bot' && !back.includes(s)).map((s) => s.id) };
  }

  /**
   * Takes back what devices that were never the owner's have chosen, the last first. What the owner has changed since is
   * theirs, and stays.
   */
  takeBack(t: Tx, { devices, by }: Pick<Disowned, 'devices' | 'by'>): string[] {
    const theirs = (state: 'applied' | 'undone') =>
      t
        .prepare(
          `SELECT id FROM model_changes WHERE state = ?
             AND device_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC, id DESC`,
        )
        .all([state, JSON.stringify(devices)]);
    const all = theirs('applied');
    const undone = theirs('undone').length;
    let [back, stays] = [0, 0];
    for (const { id } of all)
      try {
        const { left } = t.savepoint(() => this.undo(t, String(id), by));
        back++;
        stays += left.length;
      } catch (e) {
        // The tap must not fail for a bot that went, or for a choice that the owner has made since.
        if (!(e instanceof XinuError)) throw e;
        stays++;
      }
    return [
      ...(back === 0 ? [] : ['The models are again those that you had chosen.']),
      ...(stays === 0 ? [] : ['A model that it had chosen was changed again since. Look at your models.']),
      ...(undone === 0 ? [] : ['It took back a model that you had chosen. Choose it again.']),
    ];
  }

  /** The card that shows a change, so that its button finds it. */
  shownOn(t: Tx, id: string, cardId: string): void {
    t.prepare('UPDATE model_changes SET card_id = ? WHERE id = ?').run([cardId, id]);
  }
  ofCard(r: Reader, cardId: string): string | null {
    const row = r.prepare('SELECT id FROM model_changes WHERE card_id = ?').get([cardId]);
    return row === undefined ? null : String(row['id']);
  }
  /** What was asked for with a change that was shown, to show it again. */
  askedWith(r: Reader, id: string): AskedOfAll {
    const row = this.#row(r, id);
    return { role: row.role, ...row.asked };
  }

  /** With a bot goes what a change would give back to it, and a preview that names it is no longer true. */
  removed(t: Tx, slug: string): void {
    t.prepare("DELETE FROM model_changes WHERE state = 'shown' OR (scope_kind = 'bot' AND scope_id = ?)").run(
      [slug],
    );
    t.prepare(
      `UPDATE model_changes SET steps = (
         SELECT json_group_array(json(s.value)) FROM json_each(steps) s
         WHERE NOT (s.value ->> '$.scope' = 'bot' AND s.value ->> '$.id' = ?1))
       WHERE EXISTS (SELECT 1 FROM json_each(steps) s
         WHERE s.value ->> '$.scope' = 'bot' AND s.value ->> '$.id' = ?1)`,
    ).run([slug]);
  }

  /** A talk or a bot cannot be given what its agent would never ask. For one message the owner can name anybody. */
  #checkAgent(r: Reader, { scope, id }: Place, choice: Selection | null): void {
    const bot = scope === 'bot' ? id : scope === 'thread' ? threadAt(r, id)?.bot : undefined;
    if (bot === undefined || choice === null) return;
    const why = notOfAgent(r, this.#agents(), bot, choice.refs);
    if (why !== null) throw new XinuError('provider_not_allowed', why, { bot, reason: 'kept' });
  }
  #agents(): AgentParts {
    return { control: this.#o.control, roster: this.#o.roster, facts: this.#o.facts };
  }
  #checks() {
    return { control: this.#o.control, roster: this.#o.roster };
  }

  /** The change as it would be now: its steps, its lines, and the digest of all that it was worked out from. */
  #look(r: Reader, asked: AskedOfAll, threadId?: string): { steps: Step[]; lines: Line[]; digest: string } {
    const { places, resolver } = this.#o;
    const { role, choice, keepPerBot } = asked;
    const bots = (this.#o.roster()?.all(r) ?? []).filter((b) => b.state === 'active');
    const step = (place: Omit<Place, 'role'>, after: Stored): Step => ({
      ...{ ...place, role, before: places.read(r, { ...place, role }), after },
    });
    const own = [
      ...(keepPerBot ? [] : bots.map((b) => step({ scope: 'bot', id: b.slug }, null))),
      ...(threadId === undefined ? [] : [step({ scope: 'thread', id: threadId }, null)]),
    ].filter((s) => s.before !== null);
    const steps = [step({ scope: 'everyone', id: '' }, choice), ...own];
    const after: ReadPlace = (p) => {
      const changed = steps.find((s) => s.scope === p.scope && s.id === p.id && s.role === p.role);
      return changed === undefined ? places.read(r, p) : changed.after;
    };
    const first = (bot: Bot, space: string, read?: ReadPlace) =>
      resolver.layers(r, role, { bot: bot.slug, space }, read)[0];
    const lines = bots.flatMap((bot) =>
      bot.rights.spaces.map((space): Line => {
        const [now, then] = [first(bot, space), first(bot, space, after)];
        const keeps = then?.from === 'bot' || then?.from === 'space' ? then.from : undefined;
        const blocked = keeps === undefined && choice !== null ? this.#blocked(choice, space) : null;
        const where = { bot: bot.slug, space };
        const to =
          blocked === null
            ? modelsOf(then?.choice)
            : this.#instead(resolver.inTurn(r, role, where, after), space);
        const [from, itsNew] = blocked === null ? this.#apart(r, now?.choice, then?.choice) : [];
        return {
          ...{ bot: bot.slug, name: bot.file?.name ?? bot.slug, space },
          ...{ from: from ?? modelsOf(now?.choice), to: itsNew ?? to },
          ...(keeps === undefined ? {} : { keeps }),
          ...(blocked === null ? {} : { blocked }),
        };
      }),
    );
    const facts = {
      ...{ role, choice, keepPerBot, steps, lines },
      choices: bots.map((b) => [b.slug, ...b.rights.spaces.map((s) => first(b, s)?.choice ?? null)]),
      models: (choice?.refs ?? []).map((ref) =>
        this.#o
          .control()
          .profiles()
          .filter((p) => p.provider === ref.provider)
          .flatMap((p) => {
            const out = p.state === 'paused' || p.state === 'sign_in_lost' ? p.state : null;
            const offers = this.#o
              .control()
              .models(p.profile)
              .filter((m) => m.model === ref.model);
            return offers.map((m) => ({ ...m, profile: p.profile, out }));
          }),
      ),
    };
    return { steps, lines, digest: sha256Hex(canonicalJson(facts as unknown as Json)) };
  }
  /** The same model through another sign-in is a change too, as it is paid in another way. Then both say which one. */
  #apart(r: Reader, now: Selection | undefined, then: Selection | undefined): string[] {
    if (modelsOf(now) !== modelsOf(then)) return [];
    const names = signInNames(r);
    const first = (provider: string): string =>
      this.#o
        .control()
        .profiles()
        .find((p) => p.provider === provider)?.profile ?? '';
    const nameOf = ({ provider, profile, model }: ModelRef): string =>
      `${model} (${names.get(profile ?? first(provider)) ?? provider})`;
    const [from, to] = [modelsOf(now, nameOf), modelsOf(then, nameOf)];
    return from === null || to === null || from === to ? [] : [from, to];
  }
  /** The first model of these that a space can use, but for what passes by itself. */
  #instead(layers: readonly Layer[], space: string): string | null {
    for (const { choice } of layers) {
      if (choice.mode === 'automatic') return modelsOf(choice);
      const seen = this.#o.control().choices(choice.refs, contextPolicy(NONE, space));
      const one = seen.find((c) => c.skipped === undefined || !LASTING.includes(c.skipped.why));
      if (one !== undefined) return one.ref.model;
    }
    return null;
  }
  /** Why none of these can be used in a space, when that does not pass by itself. */
  #blocked({ refs, mode }: Selection, space: string): string | null {
    if (mode === 'automatic') return null;
    const seen = this.#o.control().choices(refs, contextPolicy(NONE, space));
    const [one] = seen;
    if (one?.skipped === undefined || seen.some((c) => !LASTING.includes(c.skipped?.why ?? 'cooling')))
      return null;
    return one.skipped.why === 'policy' ? 'this space may not use it' : `it ${reasonOf(one.skipped)}`;
  }

  #talks(r: Reader, role: Role, but = ''): number {
    const row = r
      .prepare(
        `SELECT count(*) AS n FROM threads WHERE archived_at IS NULL AND private_to IS NULL AND id <> ?2 AND (
           id IN (SELECT scope_id FROM model_choices WHERE scope_kind = 'thread' AND role = ?1)
           OR (?1 = 'talk' AND model_choice = 'writing'))`,
      )
      .get([role, but]);
    return Number(row?.['n']);
  }

  #row(r: Reader, id: string) {
    const row = r.prepare('SELECT * FROM model_changes WHERE id = ?').get([id]);
    if (row === undefined) throw new XinuError('not_found', 'there is no such change');
    return changeOf(row);
  }
  #keep(
    t: Tx,
    state: 'shown' | 'applied',
    { scope, id: scopeId, role }: Place,
    asked: object,
    steps: readonly Step[],
    { deviceId, threadId }: { deviceId?: string; threadId?: string | undefined },
    digest?: string,
  ): string {
    const now = this.#o.clock.now();
    const id = this.#o.newId('prp').slice('prp_'.length);
    t.prepare("DELETE FROM model_changes WHERE state = 'shown' AND created_at < ?").run([now - DAY_MS]);
    t.prepare(
      // Those of a device that the owner is asked about stay, or it could push out what the first of them had replaced.
      `DELETE FROM model_changes WHERE id IN (
         SELECT id FROM model_changes WHERE state <> 'shown' ORDER BY id DESC LIMIT -1 OFFSET ?)
         AND (device_id IS NULL OR device_id NOT IN (SELECT device_id FROM device_deeds))`,
    ).run([KEPT]);
    t.prepare(
      `INSERT INTO model_changes (id, state, scope_kind, scope_id, role, asked, digest, steps, thread_id,
         device_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[id, state, scope, scopeId, role, JSON.stringify(asked), digest ?? null, JSON.stringify(steps)],
      ...[threadId ?? null, deviceId ?? null, now, now],
    ]);
    return id;
  }
}

/** Each change with what it made of the file of its bot. */
const withParts = (steps: readonly Step[], parts: ReadonlyMap<string, PartChange>): Step[] =>
  steps.map((s) => {
    const part = s.scope === 'bot' ? parts.get(s.id) : undefined;
    return part === undefined ? s : { ...s, part };
  });
const changeOf = (row: Row) => ({
  state: String(row['state']) as 'shown' | 'applied' | 'undone',
  role: String(row['role']) as Role,
  asked: JSON.parse(String(row['asked'])) as Omit<AskedOfAll, 'role'>,
  digest: row['digest'] === null ? null : String(row['digest']),
  steps: JSON.parse(String(row['steps'])) as Step[],
  ...(row['thread_id'] === null ? {} : { threadId: String(row['thread_id']) }),
});
const modelsOf = (
  c: Selection | undefined,
  nameOf: (ref: ModelRef) => string = (ref) => ref.model,
): string | null => {
  if (c?.mode === 'automatic') return 'Automatic';
  const names = [...new Set(c?.refs.map((ref) => nameOf(ref)))];
  if (c === undefined || names.length === 0) return null;
  if (c.effort !== undefined) return `${names[0]} (${c.effort} effort)`;
  return c.mode === 'balanced' && names.length > 1 ? `${names.join(' and ')} by turns` : (names[0] ?? null);
};

/** The preview as the lines of a card. */
export function cardChange({ id, digest, lines, talks }: Preview): ModelPickerChange {
  const spaces = new Map<string, number>();
  for (const l of lines) spaces.set(l.bot, (spaces.get(l.bot) ?? 0) + 1);
  const texts = lines.map((l) => {
    const who = (spaces.get(l.bot) ?? 1) > 1 ? `${l.name} in ${l.space}` : l.name;
    if (l.keeps !== undefined)
      return `${who} keeps ${l.to ?? 'what it has'}, which was chosen for the ${l.keeps}`;
    if (l.blocked !== undefined) {
      const stays = l.from === null ? 'still has none' : `stays with ${l.from}`;
      const gets = l.to === null ? 'has none then' : `gets ${l.to} instead`;
      return `${who} ${l.from === l.to ? stays : gets}: ${l.blocked}`;
    }
    return l.from === l.to
      ? `${who} has ${l.to ?? 'none'} already`
      : `${who}: ${l.from ?? 'none'} → ${l.to ?? 'none'}`;
  });
  const own =
    talks === 0 ? [] : [talks === 1 ? 'One talk keeps its own model' : `${talks} talks keep their own model`];
  return { id, digest, lines: [...texts, ...own] };
}
