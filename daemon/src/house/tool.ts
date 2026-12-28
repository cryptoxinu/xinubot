import type { HouseCandidate, HousePart, HouseView, JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { orderRun } from '../engine/again.ts';
import { type Audience, audienceOfRun } from '../engine/automation-visibility.ts';
import { ownerZone } from '../engine/zone.ts';
import { type Reader, readRun } from '../engine/rows.ts';
import { EffectNotApplied } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { worksByMode } from '../policy/access.ts';
import { saidIn } from '../runtime/history.ts';
import { messageParts } from '../runtime/input.ts';
import type { Store } from '../store/index.ts';
import { taintIn } from '../policy/card-words.ts';
import { requireGoing } from '../tools/limits.ts';
import type { ActionFacts, LabelStore, Tool, ToolContext, ToolResult } from '../tools/types.ts';
import { serviceOf } from './accounts.ts';
import type { Target } from './acts.ts';
import { labelsOf } from './cards.ts';
import { classOf, isSafer } from './classes.ts';
import { languageOf } from './commands.ts';
import { type Describing, descriptionForm } from './describing.ts';
import type { Edited } from './edits.ts';
import { OWN, houseOfOwner } from './far/where.ts';
import { chosen, housesIn, readIn } from './far/which.ts';
import type { House } from './house.ts';
import { originOf } from './describe/near.ts';
import { calledOf } from './describe/own.ts';
import { ABILITIES, type Ability, type Value, isAct, isOfNow, loudestOf } from './model.ts';
import { asWords, wordsOf } from './grammar.ts';
import { MAX_ALIAS, Names } from './names.ts';
import { OWNER, readGroups, readPart, readParts, readRoomRows } from './rows.ts';
import { movedBy, saysWhatItMoves } from './runs.ts';
import { type Trigger, requireZone } from '../scheduler/automation.ts';
import type { RuleMaker } from './rules/maker.ts';
import { isSomebodyHome, readPhones } from './rules/presence.ts';
import { RULE_WORDS } from './rules/types.ts';
import { type HouseTalk, MOST_AT_ONCE } from './talk.ts';
import { SAY_WHAT, refusal, saying, showsOnly, wouldDo } from './words.ts';

const NAME = 'house';
/** What is heard comes within this after a question. */
const LISTEN_MS = 4_000;
/** A lock or a blind takes longer than a lamp. What is not over by then is said to be under way. */
const ANSWER_MS = 25_000;
const MOST_LOG = 30;
const AROUND_MS = 30 * 60_000;
/** Of his words, for finding the names in them. */
const MOST_WORDS = 200;
const LONGEST_NAME = 6;

const id = (prefix: string) => ({ type: 'string', pattern: `^${prefix}_[0-9A-Z]{26}$` });
const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const form = (properties: JsonObject, required: string[] = []): JsonObject => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const PARTS = { type: 'array', items: id('prt'), minItems: 1, maxItems: 100 };
const VALUE = {
  description:
    'power: "on" or "off". level: 0 to 100. white: kelvin. colour: {hue, saturation}. target: tenths of a degree, 215 is 21.5°. cover: 0 closed to 100 open, or "stop". lock: "locked". media: "playing", "paused" or {volume}; where plays of the part has them also "next", "radio" (a saved station), {step: -3 to 3} for quieter or louder, {with: id of the speaker to play along with} and "alone". vacuum: "cleaning", "paused", "docked". mode: one of the modes of the part',
};
const ACT = form(
  { parts: PARTS, group: id('grp'), ability: { type: 'string', enum: [...ABILITIES] }, value: VALUE },
  ['ability', 'value'],
);

interface ActArgs {
  parts?: string[];
  group?: string;
  ability: Ability;
  value: Value;
}
/** What an act does, as the owner allows it: from the rows of the house and nothing a model said of them. */
interface Aim extends JsonObject {
  what: string;
  parts: { id: string; name: string; kind: string; class: string; ability: string; value: Value }[];
}

export interface HouseToolParts {
  house: House;
  talk: HouseTalk;
  store: () => Store;
  /** What marks a talk, and what in it came from outside. */
  labels: () => Pick<LabelStore, 'read'>;
  describing: Describing;
  /** Null: no rule can be made here. */
  rules: () => Pick<RuleMaker, 'make' | 'ranBy' | 'place'> | null;
}
const MOST_ACROSS = 1800;
const MOST_NORTH = 900;

export function houseTool(p: HouseToolParts): Tool {
  const read = <T>(fn: (r: Reader) => T): T => p.store().readTx(fn);
  const { house, talk } = p;
  const sceneOf = (r: Reader, args: unknown) => {
    const name = asWords((args as { name: string }).name);
    return readGroups(r).find((g) => g.kind === 'scene' && asWords(g.name) === name);
  };

  /** What an act is, checked. Throws for what no signature can allow yet, before anything is asked (R-475). */
  function targetsOf(r: Reader, op: string, args: unknown): Target[] {
    let targets: Target[];
    if (op === 'scene') {
      const scene = sceneOf(r, args);
      if (scene === undefined) throw new XinuError('invalid_argument', 'no scene of the house has this name');
      targets = house.targetsOf(r, scene.id);
    } else {
      const { parts, group, ability, value } = args as ActArgs;
      if ((parts === undefined) === (group === undefined))
        throw new XinuError('invalid_argument', 'name parts or a group');
      targets =
        group === undefined
          ? [...new Set(parts)].map((part) => ({ part, ability, value }))
          : house.targetsOf(r, group, ability, value);
    }
    for (const { part, ability, value } of targets) {
      const row = readPart(r, part);
      if (row === null)
        throw new XinuError('invalid_argument', 'no such part in the house; read it for its ids');
      if (!row.abilities.includes(ability) || !isAct(ability, value, row.limits))
        throw new XinuError('invalid_argument', `a ${row.kind} takes no such value for ${ability}`);
      if (row.limits.unsaid === true) throw new XinuError('house_refused', SAY_WHAT);
      if (classOf(row.kind, ability, value, row.limits) === 'guarded')
        throw new XinuError('house_refused', refusal(row.kind));
      if (row.limits.tellsOnly?.includes(ability) === true)
        throw new XinuError('house_refused', showsOnly(row.kind));
    }
    return targets;
  }

  /** Whether the parts are listed first, and done after a tap (rule 24). */
  function asksFirst(r: Reader, op: string, targets: readonly Target[], ctx: ToolContext): boolean {
    if (op !== 'act' || !ctx.attended || worksByMode(r, readRun(r, ctx.runId))) return false;
    if (targets.length > MOST_AT_ONCE) return true;
    const named = namedIn(house, r, {
      ...{ said: ownWords(r, ctx.runId), device: deviceOf(r, ctx.runId) },
      last: talk.last.in(ctx.threadId),
    });
    return targets.some((x) => !named.has(x.part));
  }

  function aimOf(r: Reader, targets: readonly Target[]): Aim {
    const rows = targets.map((x) => ({ ...x, row: readPart(r, x.part) }));
    const names = [...new Set(rows.map((x) => x.row?.name ?? ''))];
    const [first] = targets;
    const isWatched = rows.some(
      (x) => x.row !== null && isSafer(x.row.kind, x.ability, x.value, x.row.limits),
    );
    // Of a lock it says what is wished, and nothing that reads as if it were so.
    const what =
      first === undefined
        ? ''
        : isWatched
          ? wouldDo(names.join(', '), first.ability, first.value)
          : `${names.join(', ')}: ${saying(first.ability, first.value)}`;
    return {
      what,
      parts: rows.map(({ part, ability, value, row }) => ({
        ...{ id: part, name: row?.name ?? '', kind: row?.kind ?? 'other', ability, value },
        class: row === null ? 'guarded' : classOf(row.kind, ability, value, row.limits),
      })),
    };
  }

  async function act(op: string, args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const { labels, sources } = p.labels().read(ctx.threadId);
    // The same sentence as on the card of an approval: a yes is worth what he knows of the wish.
    const taint = p.store().readTx((r) => taintIn(r, labels, sources));
    const at = { threadId: ctx.threadId, runId: ctx.runId, ...taint };
    if (ctx.approved === undefined) {
      return p.store().tx((t) => {
        talk.askFirst(t, at, targetsOf(t, op, args));
        return answer(
          { asked: true, note: 'A card lists the parts. Nothing is done until the owner says so on it.' },
          labelsOf([]),
        );
      });
    }
    // What was allowed, and nothing that has come since.
    const targets = (ctx.approved.target as unknown as Aim).parts.map((x) => ({
      ...{ part: x.id, ability: x.ability as Ability, value: x.value },
    }));
    // They all go out together, so this is the one place to look.
    requireGoing(ctx);
    const started = p.store().tx((t) => {
      const cause = `bot:${ctx.runId}` as const;
      const done = talk.do(t, at, targets, cause);
      const scene = op === 'scene' ? sceneOf(t, args) : undefined;
      if (scene !== undefined) house.sceneRan(t, scene.id, cause);
      return done;
    });
    const outcomes = await house.ended(started, ANSWER_MS);
    const rows = read((r) => targets.flatMap((x) => readPart(r, x.part) ?? []));
    const result = answer({ outcomes: outcomes as unknown as JsonObject[] }, labelsOf(rows));
    const done = outcomes.filter((o) => o.result === 'confirmed').length;
    // Refused or out of reach: it never left, and that is proved.
    if (done === 0 && outcomes.every((o) => o.result === 'refused' || o.result === 'away')) {
      const { code = 'house_refused', words = '' } = house.answerOf(outcomes);
      return { ...answer({ error: code, words }, labelsOf(rows)), isError: true, applied: false };
    }
    if (outcomes.length === 0) throw new EffectNotApplied();
    const receipt = {
      level: 'read_back' as const,
      at: ctx.clock.now(),
      ref: { confirmed: done, of: outcomes.length },
    };
    return {
      ...result,
      receipt: { ...receipt, level: done === outcomes.length ? 'read_back' : 'submitted' },
    };
  }

  /** What a connector for this thing names, or why there can be none. Only for what waits for a way. */
  function connectorFor({ key, way }: Pick<HouseCandidate, 'key' | 'way'>): JsonObject {
    if (way !== 'none' || !house.isNearOpen) return {};
    const why = house.whyNoConnector(key);
    return why === null ? { origin: originOf(key) } : { noConnector: why };
  }

  async function find({ home }: { home?: string }, ctx: ToolContext): Promise<ToolResult> {
    // The first one makes macOS ask the owner something. So each begins with his tap or his own words (R-626, point 5).
    if (!ctx.attended)
      throw new XinuError(
        'policy_blocked',
        'only the owner opens a search of the home; read the house instead',
      );
    const until = await house.find(home);
    await new Promise<void>((resolve) => {
      const timer = ctx.clock.setTimer(LISTEN_MS, resolve);
      ctx.signal.addEventListener('abort', () => (timer.cancel(), resolve()), { once: true });
    });
    const { candidates, counts } = read((r) => house.view(r));
    // The key is for the app, which can hide one. A model needs that of a thing for which it may write a connector.
    const there = candidates.filter((c) => home === undefined || c.home === home);
    const heard = there.map((c) => ({
      ...(c.home === undefined ? {} : { home: c.home }),
      ...{ shown: c.shown, says: c.says, way: c.way, isNew: c.isNew },
      ...(c.maker === undefined ? {} : { maker: c.maker }),
      ...connectorFor(c),
    }));
    return answer({ until, heard, hubs: counts.hubs }, labelsOf([], true));
  }

  async function show(
    { room, part, group }: { room?: string; part?: string; group?: string },
    ctx: ToolContext,
  ): Promise<ToolResult> {
    if (part !== undefined) {
      const row = read((r) => readPart(r, part));
      if (row !== null && !row.tells) await house.read(part);
    }
    return read((r) => {
      const view = house.view(r);
      const members = view.groups.find((g) => g.id === group)?.members.map((m) => String(m.part));
      const all = readParts(r);
      // Never when, and never to a run that nobody watches (R-485).
      const isHome = ctx.attended ? isSomebodyHome(readPhones(r)) : null;
      const rows = all.filter(
        (x) =>
          (room === undefined || x.room === room) &&
          (part === undefined || x.id === part) &&
          (group === undefined || members?.includes(x.id) === true),
      );
      return answer(
        {
          ...{ place: view.place, line: view.line },
          ...(isHome === null ? {} : { home: isHome ? 'Somebody is home now.' : 'Nobody is home now.' }),
          ...housesOf(r, view, ctx),
          rooms: view.rooms.map((x) => ({
            ...{ id: x.id, name: x.name },
            ...(x.home === undefined ? {} : { home: x.home }),
          })),
          groups: view.groups.map((g) => ({ id: g.id, name: g.name, kind: g.kind })),
          parts: house.shown(rows).map((x) => brief(x, view.asOf)),
        },
        // Its line can name any thing of the house, and all of the rooms stand in it.
        labelsOf(all, false, { rooms: readRoomRows(r) }),
      );
    });
  }

  /** The other houses, and in which one the owner is: for a run that they watch, and as no more than that (R-485). */
  function housesOf(r: Reader, { homes = [] }: HouseView, ctx: ToolContext): JsonObject {
    if (homes.length === 0) return {};
    const at = ctx.attended ? houseOfOwner(r, deviceOf(r, ctx.runId)) : null;
    return {
      homes: homes.map(({ id, name, place, line }) => ({ id, name, place, line })),
      note: 'What has no home is in the house of the server. When the owner names no house, act in the one where the owner is; when that is not known, ask in one short question.',
      ...(at === null ? {} : { ownerIsIn: at === OWN ? 'the house of the server' : at }),
    };
  }

  function explain({ part, around }: { part: string; around?: number }, ctx: ToolContext): ToolResult {
    return read((r) => {
      const there = audienceOfRun(r, ctx.runId);
      const row = readPart(r, part);
      if (row === null) throw new XinuError('not_found', 'no such part in the house');
      const [from, to] =
        around === undefined ? [0, Number.MAX_SAFE_INTEGER] : [around - AROUND_MS, around + AROUND_MS];
      const log = r
        .prepare(
          `SELECT at, ability, value_from, value_to, cause, result, left_out FROM house_log
           WHERE part_id = ? AND at BETWEEN ? AND ? ORDER BY at DESC, id DESC LIMIT ?`,
        )
        .all([part, from, to, MOST_LOG]);
      const changes = log.map((l) => ({
        ...{ at: Number(l['at']), ability: String(l['ability']), result: String(l['result']) },
        ...{ from: parsed(l['value_from']), ...byOf(r, String(l['cause']), there) },
        // What was only asked for is no state that it had.
        ...{ [SO.has(String(l['result'])) ? 'to' : 'asked']: parsed(l['value_to']) },
        ...(l['left_out'] === null ? {} : { turnsBeforeItLeftOut: Number(l['left_out']) }),
      }));
      const [{ reach } = row] = house.shown([row]);
      return answer({ part: row.name, reach, changes }, labelsOf([row]));
    });
  }

  /** Who did it. A rule is named beside it, as text that somebody has written. */
  function byOf(r: Reader, cause: string, there: Audience): JsonObject {
    const [who = '', id = ''] = cause.split(':');
    const by = SAID[who] ?? 'unknown';
    const ran = who === 'rule' ? (p.rules()?.ranBy(r, id, there) ?? null) : null;
    if (ran === 'hidden') return { by: 'another rule' };
    return ran === null ? { by } : { by, rule: ran.name, ran: ran.how };
  }

  /** A rule that the bot has typed goes before the owner, whose tap turns it on. The card is made by code (R-479). */
  function rule(args: unknown, ctx: ToolContext): ToolResult {
    const rules = p.rules();
    if (rules === null) throw new XinuError('unsupported', 'no rule for the home can be made here now');
    if (!ctx.attended)
      throw new XinuError('policy_blocked', 'a rule for the home is made only when the owner asks for it');
    const { labels } = p.labels().read(ctx.threadId);
    const made = p.store().tx((t) =>
      rules.make(t, args as { name: string; rule: unknown; trigger?: Trigger }, {
        ...{ bot: ctx.bot, space: ctx.space, runId: ctx.runId, threadId: ctx.threadId, labels },
        provenance: 'bot',
      }),
    );
    if ('faults' in made) {
      const faults = made.faults as unknown as JsonObject[];
      return {
        ...answer({ error: 'invalid_argument', faults }, labelsOf([], true)),
        isError: true,
        applied: false,
      };
    }
    const note =
      'A card says the rule in one sentence, with what it would have done last week. It is off until the owner turns it on there. Do not say it again in your own words.';
    return answer({ proposed: true, slug: made.slug, note }, labelsOf([]));
  }

  /** Where the house is, for the sun: the town that the owner has named, rounded so far that it says no more than that. */
  function placeIs(args: unknown, ctx: ToolContext): ToolResult {
    const rules = p.rules();
    if (rules === null) throw new XinuError('unsupported', 'no rule for the home can be made here now');
    const {
      label,
      latTenths: lat,
      lonTenths: lon,
      tz,
    } = args as {
      label: string;
      latTenths: number;
      lonTenths: number;
      tz?: string;
    };
    return p.store().tx((t) => {
      if (!` ${asWords(ownWords(t, ctx.runId))} `.includes(` ${asWords(label)} `))
        throw new XinuError('policy_blocked', 'the owner has not said this place in this chat');
      if (tz === 'owner')
        throw new XinuError('invalid_argument', 'the house has a zone of its own', { field: 'tz' });
      if (tz !== undefined) requireZone(tz);
      rules.place(t, { label, lat, lon, tz: tz ?? ownerZone(t) });
      return answer({ ok: true }, labelsOf([]));
    });
  }

  /** A name, a room, a group: only in words that the owner said himself in this run (R-470). */
  function write(op: string, args: unknown, ctx: ToolContext): ToolResult {
    return p.store().tx((t) => {
      const own = ` ${asWords(ownWords(t, ctx.runId))} `;
      const hasSaid = (name: string): boolean => asWords(name) !== '' && own.includes(` ${asWords(name)} `);
      const his = (name: string): string => {
        if (!hasSaid(name))
          throw new XinuError('policy_blocked', 'the owner has not said this name in this chat');
        return name.trim();
      };
      const { edits } = house;
      const change = (): Edited => {
        if (op === 'name') {
          const { part, alias } = args as { part: string; alias: string };
          const named = edits.patchPart(t, part, { name: his(alias) });
          edits.alias(t, alias, part);
          return named;
        }
        if (op === 'room') {
          const { part, room } = args as { part: string; room: string };
          const there = readRoomRows(t).find((x) => x.id === room || asWords(x.name) === asWords(room));
          if (there === undefined) return edits.patchPart(t, part, { newRoom: his(room) });
          // A room that is there becomes the owner's when they say its name, like one that they make.
          const isNamed = there.by !== OWNER && hasSaid(there.name);
          return edits.patchPart(t, part, isNamed ? { newRoom: there.name } : { room: there.id });
        }
        if (op === 'runs') {
          const { part, runs } = args as { part: string; runs: string };
          const row = readPart(t, part);
          // A bot could pick "lamp" out of whatever they said, and the garage would be open to it.
          const opens = row?.limits.unsaid === true && movedBy(row.kind, runs) !== 'unclear';
          if (opens && !saysWhatItMoves(ownWords(t, ctx.runId), row.name, runs))
            throw new XinuError('policy_blocked', SAY_WHAT);
          return edits.patchPart(t, part, { runs: his(runs) });
        }
        const { name, parts } = args as { name: string; parts?: string[] };
        if (op === 'group') return edits.group(t, his(name), parts ?? []);
        const { group, words } = edits.saveScene(t, his(name), parts);
        if (group === null) throw new XinuError('conflict', words);
        return { words };
      };
      const { words } = change();
      // For the bot to pass on: what else is another now.
      return answer(
        { ok: true, ...(words === undefined ? {} : { tell: words }) },
        labelsOf([], words !== undefined),
      );
    });
  }

  /** The owner has signed it. What is left is his: the key goes on the form, and the first act is a tap of his. */
  async function describe(ctx: ToolContext): Promise<ToolResult> {
    const d = await p.describing.keep(ctx);
    return {
      ...answer(
        {
          ...{ ok: true, service: serviceOf(d), called: calledOf(d) },
          next:
            d.key === undefined
              ? 'Offer this service with connections.offer. It asks for no key.'
              : 'Offer this service with connections.offer. The owner types the key on the form there, never in the chat.',
          then: SAY_WHAT,
        },
        labelsOf([]),
      ),
      receipt: { level: 'read_back', at: ctx.clock.now(), ref: { slug: d.slug } },
    };
  }

  const inside = (schema: JsonObject) => ({
    schema,
    effect: 'internal_write' as const,
    labels: 'per_result' as const,
  });
  const look = (schema: JsonObject) => ({ schema, effect: 'read' as const, labels: 'per_result' as const });
  const outside = (schema: JsonObject) => ({
    ...{ schema, labels: 'per_result' as const },
    effect: (args: unknown, ctx: ToolContext) =>
      read((r) =>
        asksFirst(r, 'act', targetsOf(r, 'act', args), ctx) ? 'internal_write' : 'external_effect',
      ),
  });

  return {
    name: NAME,
    load: 'deferred',
    description:
      'The things of the home, and of another house of the owner where a Mac of theirs is: lamps, plugs, locks, blinds, heating, sensors. Read it for the ids of parts, rooms and groups, set a part to a value, find devices that can be added, and see what changed and who did it. Keep what the owner says a thing runs or moves, and save the lights as they are now as a scene. Make a rule for what the home does by itself: at a time, at sunset, when somebody comes or goes, when a sensor or a thing changes. For a maker that nothing here knows, describe its documented interface for the owner to sign. It cannot unlock, open or disarm.',
    localSummary: 'Lamps, plugs, blinds, heating and sensors of the home: read, set, find, name',
    operations: {
      find: { ...look(form({ home: id('dev') })), timeoutMs: 30_000 },
      read: look(form({ room: id('rm'), part: id('prt'), group: id('grp') })),
      explain: look(form({ part: id('prt'), around: { type: 'integer', minimum: 0 } }, ['part'])),
      act: outside(ACT),
      scene: { ...look(form({ name: text(64) }, ['name'])), effect: 'external_effect' },
      name: inside(form({ part: id('prt'), alias: text(MAX_ALIAS) }, ['part', 'alias'])),
      room: inside(form({ part: id('prt'), room: text(64) }, ['part', 'room'])),
      group: inside(form({ name: text(64), parts: PARTS }, ['name', 'parts'])),
      runs: inside(form({ part: id('prt'), runs: text(40) }, ['part', 'runs'])),
      save: inside(form({ name: text(64), parts: PARTS }, ['name'])),
      describe: {
        ...look(form({ description: descriptionForm(house.isNearOpen) }, ['description'])),
        effect: 'external_effect',
      },
      rule: inside(
        form(
          {
            name: text(64),
            rule: { type: 'object', description: RULE_WORDS },
            trigger: {
              type: 'object',
              description:
                'only with when null: {kind:"cron", expr, tz:"owner"} or another trigger of the schedule tool',
            },
          },
          ['name', 'rule'],
        ),
      ),
      place: inside(
        form(
          {
            label: { ...text(80), description: 'the town, in the words of the owner' },
            latTenths: { type: 'integer', minimum: -MOST_NORTH, maximum: MOST_NORTH },
            lonTenths: { type: 'integer', minimum: -MOST_ACROSS, maximum: MOST_ACROSS },
            tz: { ...text(64), description: 'the zone of that town, as "Europe/Berlin"' },
          },
          ['label', 'latTenths', 'lonTenths'],
        ),
      ),
    },
    facts(op, args, ctx): Promise<ActionFacts> {
      return Promise.try(() => {
        if (op === 'describe') return p.describing.facts(args as { description: JsonObject }, ctx);
        const target = ['act', 'scene'].includes(op) ? read((r) => aimOf(r, targetsOf(r, op, args))) : {};
        const payload = new TextEncoder().encode(
          canonicalJson(op === 'act' || op === 'scene' ? target : (args as JsonObject)),
        );
        return { subject: null, risks: [], target, account: null, machine: 'host', payload };
      });
    },
    run(op, args, ctx) {
      if (op === 'act' || op === 'scene') return act(op, args, ctx);
      if (op === 'describe') return describe(ctx);
      if (op === 'find') return find(args as { home?: string }, ctx);
      if (op === 'read') return show(args as { room?: string; part?: string; group?: string }, ctx);
      return Promise.try(() => {
        if (op === 'explain') return explain(args as { part: string; around?: number }, ctx);
        if (op === 'rule') return rule(args, ctx);
        return op === 'place' ? placeIs(args, ctx) : write(op, args, ctx);
      });
    },
    // What a thing was asked for is not looked up again: it says itself what it is.
    looksUp: ['describe'],
    about: 'the description of your home',
    lookup: (_, action) => Promise.try(() => p.describing.wasKept(action.target)),
    summary: (op) =>
      ({
        ...{
          find: 'Listening for devices at home',
          read: 'Looking at the home',
          explain: 'Reading what changed',
        },
        ...{ act: 'Setting something at home', scene: 'Setting a scene' },
        ...{ describe: 'Describing a connector', rule: 'Writing a rule for the home' },
      })[op] ?? 'Changing the home',
  };
}

const answer = (value: JsonObject, labels: Labels): ToolResult => ({
  ...{ content: [{ type: 'text', text: JSON.stringify(value) }], origin: 'system', labels },
});
const parsed = (v: unknown): Value => (typeof v === 'string' ? (JSON.parse(v) as Value) : null);

function brief(p: HousePart, now: number): JsonObject {
  const { asked } = p;
  return {
    ...{ id: p.id, name: p.name, kind: p.kind, class: p.class, reach: p.reach },
    // What it was when it was last heard is no word of now, and a bot must not pass it on as one.
    ...(isOfNow(p.reach) ? {} : { isOld: true }),
    ...(p.room === undefined ? {} : { room: p.room }),
    ...(p.home === undefined ? {} : { home: p.home }),
    ...(p.nameBy === 'device' ? { nameByDevice: true } : {}),
    ...(p.leaveAlone ? { leaveAlone: true } : {}),
    ...(p.limits.plays === undefined ? {} : { plays: p.limits.plays, loudest: loudestOf(p.limits) }),
    ...(p.limits.unsaid === true ? { ownerHasToSayWhatItMoves: true } : {}),
    ...(asked === undefined ? {} : { asked: { ability: asked.ability, value: asked.value } }),
    abilities: p.abilities,
    state: Object.fromEntries(
      p.state.map((s) => [
        s.ability,
        { value: s.value, source: s.source, secondsAgo: Math.max(0, Math.round((now - s.at) / 1000)) },
      ]),
    ),
  };
}
/** How a row of the log ended when the thing was so. */
const SO: ReadonlySet<string> = new Set(['told', 'confirmed']);
const SAID: Readonly<Record<string, string>> = {
  ...{ you: 'the owner, in Xinu Bot', bot: 'a bot', rule: 'a rule' },
  ...{ switch: 'a switch, or another app', maker: 'the maker or the device itself' },
};

/** What the owner typed or spoke himself in this run. */
export function ownWords(r: Reader, runId: string): string {
  return r
    .prepare(
      `SELECT blocks FROM messages WHERE run_id IN (?1, ${orderRun('?1')}) AND role = 'owner' ORDER BY n`,
    )
    .all([runId])
    .flatMap((m) => saidIn(messageParts(JSON.parse(String(m['blocks'])) as MessageBlock[])))
    .filter((s) => s.by === 'owner')
    .map((s) => s.text)
    .join('\n');
}

const deviceOf = (r: Reader, runId: string): string =>
  String(
    r
      .prepare(
        `SELECT device_id FROM messages WHERE run_id IN (?1, ${orderRun('?1')}) AND role = 'owner' ORDER BY n DESC LIMIT 1`,
      )
      .get([runId])?.['device_id'],
  );

/**
 * The parts that a text of his names, in the one house of which it speaks. Where nobody can tell which house that is, it
 * names none, and a card lists what would be done.
 */
export function namedIn(
  house: House,
  r: Reader,
  { said, device, last }: { said: string; device: string; last: string | null },
): Set<string> {
  const { readings } = readIn(said, housesIn(house.view(r)), (words, { view }) => {
    const found = namesIn(view, words);
    return found.size === 0 ? null : [...found];
  });
  return new Set(chosen(r, readings, { device, last })?.means);
}
/** By their name, by a room with a kind, by a group, or as "all the lights". */
function namesIn(view: HouseView, said: string): Set<string> {
  const names = new Names(view, languageOf('en'));
  const words = wordsOf(said).slice(0, MOST_WORDS);
  const found = new Set<string>();
  for (let from = 0; from < words.length; from++)
    for (let n = 1; n <= LONGEST_NAME && from + n <= words.length; n++) {
      const m = names.resolve(words.slice(from, from + n));
      if (m === null || ('how' in m && m.how === 'room')) continue;
      // A room by itself names none of the things in it.
      for (const part of 'ask' in m ? m.ask : m.parts) found.add(part);
    }
  return found;
}
