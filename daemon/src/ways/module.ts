import type { Labels, WaysAnswer, WaysQuery, WaysRequest } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type {} from '../connectors/mail/module.ts';
import { registerSystemJob } from '../engine/registry.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { onQuestion } from '../gateway/asked.ts';
import { onOwnerPress, ownerActed } from '../gateway/owner-act.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { DaemonModule, Host } from '../host.ts';
import type { CallContext } from '../ports.ts';
import { promptPart } from '../prompt/parts.ts';
import { type RouteInput, mount } from '../routes.ts';
import { ownWords } from '../skills/hints.ts';
import { type Tx, openOf } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import {
  type Keeps,
  SPLIT,
  TALK,
  askOne,
  chatFor,
  nextStep,
  onSplit,
  onTalk,
  say,
  sourceOf,
  splitOver,
  talkOver,
} from './asking.ts';
import { forgetOld, forgetUsed, keepUsed } from './block.ts';
import { answeredIn, correctedIn, isEarlier } from './earlier.ts';
import { dueAnswers, keepRead } from './everyday.ts';
import {
  type Known,
  knownIn,
  mark,
  marksOf,
  peopleIn,
  removedAll,
  rowsOf,
  rulesOf,
  saidOf,
  unmark,
} from './known.ts';
import { type PageOf, pageOf } from './page.ts';
import { keepPast, lookAt } from './past.ts';
import { givenTo } from './run.ts';
import type { Look } from './signs.ts';
import { type Said, LEARNS_FOR, keyIn, keyText } from './types.ts';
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
        const { personOf, whom, nameOf } = peopleIn(r, h.optional('people'), space);
        return { look: { r, space, personOf, whom, now: h.clock.now(), zone: ownerZone(r) }, nameOf };
      };
      const keeps: Keeps = {
        write: (t, f) => h.port('memoryService').writeIn(t, f),
        forget(t, space, key) {
          const ids = rowsOf(t, lookFor(t, space).look, key);
          if (ids.length > 0) h.port('memoryService').forgetIn(t, ids, 'taken away on "How I do things"');
        },
      };
      const known = (r: Reader, space: string): Known => knownIn(lookFor(r, space).look);
      const said = (r: Reader, space: string): Said[] => saidOf(r, lookFor(r, space).look);

      h.extend('memoryService', (m) => {
        m.onAnswers({
          due: (r, threadId) =>
            dueAnswers(r, { threadId, now: h.clock.now(), staysWithOne: m.staysWithOne(r) }),
          read(t, answers, everyday) {
            keepRead(t, answers, everyday, h.clock.now());
          },
        });
      });
      onOwnerPress((t, p) => {
        t.prepare(
          `INSERT INTO way_presses (ref, kind, device_id, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (ref, kind) DO NOTHING`,
        ).run([p.ref, p.kind, p.deviceId, h.clock.now()]);
      });
      onQuestion(SPLIT, {
        over: (r, q) => splitOver(r, q, said),
        act(t, card, a, c) {
          onSplit(t, keeps, said, { ...a, cardId: card.id }, c, h.clock.now());
        },
      });
      onQuestion(TALK, {
        over: talkOver,
        act(t, card, a, c) {
          onTalk(
            t,
            keeps,
            (x, s) => ({ said: said(x, s), off: rulesOf(x, s).off }),
            { ...a, cardId: card.id, threadId: card.threadId },
            c,
            h.clock.now(),
          );
        },
      });
      promptPart('volatile', ({ runId, input }) => Promise.try(() => given(h, runId, ownWords(input))), [
        'ways',
      ]);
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
              const { off, from } = rulesOf(t, space);
              if (off.has('priorities') || from >= now) return;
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
          ...earlierIn(r, look, nameOf),
          past: { hasMail, isRunning: looking.has(space) },
        });
      };
      const earlierIn = (
        r: Reader,
        { space, now }: Look,
        nameOf: NameOf,
      ): Pick<PageOf, 'asked' | 'corrected'> => {
        const from = { space, now, rules: rulesOf(r, space), nameOf };
        const bots = r
          .prepare('SELECT DISTINCT bot FROM threads WHERE space = ? AND private_to IS NULL')
          .all([space])
          .map((b) => String(b['bot']));
        return {
          asked: answeredIn(r, from),
          corrected: bots.flatMap((bot) => correctedIn(r, from, bot)),
        };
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
            const [key, words] = [keyOf(), body.text?.trim() ?? ''];
            if (key.name === 'risk') return wrong('key', 'is a risk, which is only removed');
            if (words === '') return wrong('text', 'is empty');
            const source = sourceOf(c, body.clientOpId);
            if (!say(t, keeps, said(t, space), { space, key, text: words, source, now }))
              return wrong('text', 'cannot be kept: it is empty or holds a secret');
            return;
          }
          case 'remove': {
            if (isEarlier(body.key ?? ''))
              return mark(t, { space, key: body.key ?? '', state: 'removed' }, now);
            const key = keyOf();
            // It leaves memory too, or a search would still find it. Of a risk a bot says from then on once more.
            keeps.forget(t, space, key);
            if (key.name === 'risk') return;
            return mark(t, { space, key: keyText(key), state: 'removed' }, now);
          }
          case 'restore': {
            const key = isEarlier(body.key ?? '') ? (body.key ?? '') : keyText(keyOf());
            return unmark(t, { space, key, state: 'removed' });
          }
          case 'clear':
            keeps.forget(t, space);
            forgetUsed(t, space);
            t.prepare('DELETE FROM way_past WHERE space = ?').run([space]);
            t.prepare(
              "DELETE FROM way_marks WHERE space = ? AND state IN ('talking', 'talked', 'looked', 'everyday', 'own')",
            ).run([space]);
            return removedAll(t, space, now);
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
function given(h: Host, runId: string, words: string): { ways: string; labels: Labels } {
  const none = { ways: '', labels: NONE };
  const run = h.store.readTx((r) => r.prepare('SELECT bot, space FROM runs WHERE id = ?').get([runId]));
  if (run === undefined || words.trim() === '') return none;
  const [bot, space] = [String(run['bot']), String(run['space'])];
  const memory = h.optional('memoryService');
  if (memory === null) return none;
  // A bot that may not know the facts of a space learns nothing of its owner there either.
  const scopes = h.port('spaceContext').of(runId).scopes();
  if (!scopes.some((s) => s.scope === `space:${space}` && s.reads.includes('fact'))) return none;
  const now = h.clock.now();
  const { text, used, labels } = h.store.readTx((r) =>
    givenTo(r, {
      ...{ runId, bot, space, words, now, zone: ownerZone(r), people: h.optional('people') },
      isSensitive: (x, said) => memory.isSensitive(x, said),
      staysWithOne: (x) => memory.staysWithOne(x),
    }),
  );
  h.store.tx((t) => {
    keepUsed(t, runId, space, used, now);
  });
  return text === '' ? none : { ways: text, labels };
}
