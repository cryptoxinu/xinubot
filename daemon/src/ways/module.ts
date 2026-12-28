import type { Labels, WaysAnswer, WaysQuery, WaysRequest } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayIn } from '../connectors/calendar/time.ts';
import type {} from '../connectors/mail/module.ts';
import { registerSystemJob } from '../engine/registry.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { onQuestion } from '../gateway/asked.ts';
import { onOwnerPress, ownerActed } from '../gateway/owner-act.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { DaemonModule, Host } from '../host.ts';
import { labelled } from '../memory/retrieve/block.ts';
import type { CallContext } from '../ports.ts';
import { promptPart } from '../prompt/parts.ts';
import { type RouteInput, mount } from '../routes.ts';
import { ownWords } from '../skills/hints.ts';
import { type Tx, openOf } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import {
  type WriteFact,
  SPLIT,
  TALK,
  askOne,
  chatFor,
  nextStep,
  onSplit,
  onTalk,
  say,
  sourceOf,
} from './asking.ts';
import { blockOf, forgetOld, keepUsed, whyOf } from './block.ts';
import { areasIn, asksWhy, chosen } from './choose.ts';
import { earlierOf } from './earlier.ts';
import { type Known, knownIn, mark, marksOf, peopleIn, unmark } from './known.ts';
import { pageOf } from './page.ts';
import { keepPast, lookAt } from './past.ts';
import type { Look } from './signs.ts';
import { AREAS, LEARNS_FOR, keyIn, keyText } from './types.ts';
import type { NameOf } from './words.ts';

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};

/** How the owner decides, learned from what they do, so that a bot does a task as they would have done it (L98). */
export function waysModule(): DaemonModule {
  /** Spaces whose past mail is being looked at now. */
  const looking = new Set<string>();
  const ended = new AbortController();
  let looks: Promise<void> = Promise.resolve();
  return {
    name: 'ways',
    core: false,
    requires: ['roster', 'spaceContext'],
    wants: ['people', 'memoryService', 'mail'],
    wire(h) {
      const lookFor = (r: Reader, space: string): { look: Look; nameOf: NameOf } => {
        const { personOf, nameOf } = peopleIn(r, h.optional('people'), space);
        return { look: { r, space, personOf, now: h.clock.now(), zone: ownerZone(r) }, nameOf };
      };
      const write: WriteFact = (t, f) => h.port('memoryService').writeIn(t, f);
      const known = (r: Reader, space: string): Known => knownIn(lookFor(r, space).look);

      onOwnerPress((t, p) => {
        t.prepare(
          `INSERT INTO way_presses (ref, kind, device_id, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (ref, kind) DO NOTHING`,
        ).run([p.ref, p.kind, p.deviceId, h.clock.now()]);
      });
      onQuestion(SPLIT, (t, card, a, c) => {
        onSplit(t, write, (x, s) => known(x, s).said, { ...a, cardId: card.id }, c, h.clock.now());
      });
      onQuestion(TALK, (t, card, a, c) => {
        onTalk(t, write, known, { ...a, cardId: card.id, threadId: card.threadId }, c, h.clock.now());
      });
      promptPart(
        'volatile',
        ({ runId, input }) => Promise.try(() => given(h, lookFor, runId, ownWords(input))),
        ['ways'],
      );
      registerSystemJob('ways.ask', 'daily@10:20', () =>
        Promise.try(() => {
          const now = h.clock.now();
          h.store.tx((t) => forgetOld(t, now, LEARNS_FOR));
          for (const space of h.store.readTx((r) => spacesOf(h, r)))
            h.store.tx((t) => {
              const { look, nameOf } = lookFor(t, space);
              askOne(t, { space, known: knownIn(look), nameOf, now });
            });
        }),
      );

      /** One account after the other. What was read of one holds, whatever becomes of the next. */
      const lookBack = async (space: string): Promise<void> => {
        const mail = h.optional('mail')?.connector;
        try {
          for (const a of mail?.accounts(space) ?? []) {
            if (ended.signal.aborted) return;
            const now = h.clock.now();
            const found = await lookAt(mail as NonNullable<typeof mail>, a, now);
            h.store.tx((t) => {
              // Removed, or the area switched off, while it was read.
              if (
                t.prepare("SELECT 1 AS n FROM accounts WHERE id = ? AND state <> 'removing'").get([a.id]) ===
                undefined
              )
                return;
              if (marksOf(t, space, 'off').has('priorities')) return;
              keepPast(t, { space, accountId: a.id, found, personOf: lookFor(t, space).look.personOf });
              mark(t, { space, key: a.id, state: 'looked' }, now);
            });
          }
        } catch (e) {
          h.log.error('ways.past', e, { space });
        } finally {
          looking.delete(space);
        }
      };

      const page = (r: Reader, space: string): WaysAnswer => {
        const { look, nameOf } = lookFor(r, space);
        const hasMail =
          r
            .prepare(
              "SELECT 1 AS n FROM accounts WHERE space = ? AND kind = 'mail' AND state <> 'removing' LIMIT 1",
            )
            .get([space]) !== undefined;
        return pageOf(r, {
          ...{ space, now: look.now, zone: look.zone, known: knownIn(look), nameOf },
          past: { hasMail, isRunning: looking.has(space) },
        });
      };
      const checkSpace = (r: Reader, space: string): void => {
        if (!spacesOf(h, r).includes(space)) hidden('space');
      };
      mount<RouteInput<null, WaysQuery>, WaysAnswer>('GET /ways', {
        handle(t, { query }) {
          checkSpace(t, query.space);
          return { status: 200, response: page(t, query.space) };
        },
      });
      mount<RouteInput<WaysRequest>, WaysAnswer>('POST /ways', {
        handle(t, { body }, c) {
          checkSpace(t, body.space);
          act(t, body, c);
          ownerActed(t, c.deviceId, h.clock.now());
          return { status: 200, response: page(t, body.space) };
        },
      });

      function act(t: Tx, body: WaysRequest, c: CallContext): void {
        const { space } = body;
        const now = h.clock.now();
        const keyOf = () => keyIn(body.key ?? '') ?? wrong('key', 'is none of the ways');
        switch (body.act) {
          case 'correct': {
            const [key, text] = [keyOf(), body.text?.trim() ?? ''];
            if (key.name === 'risk') return wrong('key', 'is a risk, which is only removed');
            if (text === '') return wrong('text', 'is empty');
            const source = sourceOf(c, body.clientOpId);
            if (!say(t, write, known(t, space).said, { space, key, text, source, now }))
              return wrong('text', 'cannot be kept: it is empty or holds a secret');
            return;
          }
          case 'remove': {
            const key = keyOf();
            if (key.name === 'risk') {
              const ids = known(t, space)
                .risks.filter((s) => keyText(s.key) === keyText(key))
                .map((s) => s.factId);
              // From then on a bot says it once more.
              if (ids.length > 0) h.port('memoryService').forgetIn(t, ids, 'taken away on "How I do things"');
              return;
            }
            const own = known(t, space).said.find((s) => keyText(s.key) === keyText(key));
            if (own !== undefined)
              say(t, write, [own], { space, key, text: '(none)', source: sourceOf(c, body.clientOpId), now });
            return mark(t, { space, key: keyText(key), state: 'removed' }, now);
          }
          case 'restore':
            return unmark(t, { space, key: keyText(keyOf()), state: 'removed' });
          case 'area': {
            const { area, on } = body;
            if (area === undefined || on === undefined) return wrong('area', 'and on are both needed');
            if (on) return unmark(t, { space, key: area, state: 'off' });
            return mark(t, { space, key: area, state: 'off' }, now);
          }
          case 'talk': {
            if (marksOf(t, space, 'talking').size > 0) return;
            const { threadId } = body;
            if (threadId !== undefined && !new Visibility(t, c.deviceId).thread(threadId))
              return hidden('thread');
            const chat = chatFor(t, space, threadId);
            if (chat === null || (threadId !== undefined && chat !== threadId))
              return wrong('threadId', 'is no open chat of this space');
            nextStep(t, { space, threadId: chat, from: 0, known: known(t, space), now });
            return;
          }
          case 'past': {
            if (looking.has(space)) return;
            if (known(t, space).off.has('priorities')) return wrong('area', 'is switched off');
            looking.add(space);
            openOf(t).afterCommit.push(() => void (looks = looks.then(() => lookBack(space))));
          }
        }
      }
    },
    async stop() {
      ended.abort();
      await looks;
    },
  };
}

const spacesOf = (h: Host, r: Reader): string[] => [
  ...new Set(
    h
      .port('roster')
      .all(r)
      .flatMap((b) => b.rights.spaces),
  ),
];

/** What a run is told of how the owner decides, and the row that says so afterwards. */
function given(
  h: Host,
  lookFor: (r: Reader, space: string) => { look: Look; nameOf: NameOf },
  runId: string,
  words: string,
): { ways: string; labels: Labels } {
  const none = { ways: '', labels: NONE };
  const run = h.store.readTx((r) =>
    r
      .prepare(
        `SELECT x.bot, x.space, x.attended, h.private_to FROM runs x JOIN threads h ON h.id = x.thread_id WHERE x.id = ?`,
      )
      .get([runId]),
  );
  if (run === undefined || words.trim() === '') return none;
  const [bot, space] = [String(run['bot']), String(run['space'])];
  // A bot that may not know the facts of a space learns nothing of its owner there either.
  const scopes = h.port('spaceContext').of(runId).scopes();
  if (!scopes.some((s) => s.scope === `space:${space}` && s.reads.includes('fact'))) return none;
  const { text, used } = h.store.readTx((r) => {
    const { look, nameOf } = lookFor(r, space);
    const dayOf = (at: number): string => dayIn(at, look.zone);
    if (asksWhy(words)) return whyOf(r, runId, nameOf, dayOf);
    const areas = areasIn(words);
    const known = knownIn(look, areas, bot);
    const isOff = AREAS.some((a) => known.off.has(a) && areas.includes(a) && a !== 'asking');
    return blockOf(
      {
        ...{ words, items: chosen(words, known, nameOf) },
        earlier: known.off.has('asking')
          ? { asked: [], corrected: [] }
          : earlierOf(r, { words, space, bot, now: look.now }),
        asksOnce: run['attended'] === 1 && !isOff,
      },
      nameOf,
      dayOf,
    );
  });
  h.store.tx((t) => {
    keepUsed(t, runId, space, used, h.clock.now());
  });
  if (text === '') return none;
  return { ways: text, labels: used.length === 0 ? NONE : labelled(NONE, space, false) };
}
