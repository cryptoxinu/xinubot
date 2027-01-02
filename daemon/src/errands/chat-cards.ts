import type { JsonObject, QuestionCard } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { WHO_WRITES_CHAT, onQuestion, putQuestion, takeBack } from '../gateway/asked.ts';
import type { CodeQuestion, QuestionKind } from '../gateway/ports.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { insideQuotes, outsideName } from '../policy/outside-name.ts';
import { TAKE_OVER, whoWritesCard } from '../runtime/who-writes.ts';
import type { Tx } from '../store/index.ts';
import { end, wake } from './flow.ts';
import type { ErrandParts } from './parts.ts';
import { change, findErrand } from './store.ts';
import type { Chat, Errand } from './types.ts';

/** A message for a desk that says something which nobody has told the bot, or that binds the owner to something. */
const SAY = 'errand_say';
export const SEND_IT = 'Send it';
export const NOT_THIS = 'Do not send it';
const MOST_QUOTED = 600;
const MOST_GIVEN = 30;

const hostOf = (e: Errand): string => URL.parse(e.origin)?.host ?? e.origin;
const quoted = (s: string): string =>
  `“${insideQuotes(s.length <= MOST_QUOTED ? s : `${s.slice(0, MOST_QUOTED - 1)}…`)}”`;

export function chatOf(e: Errand): Chat {
  const { chat } = e.plan;
  if (chat === undefined) throw new XinuError('invalid_argument', 'this is a form and no chat');
  return chat;
}
export const withChat = (p: ErrandParts, t: Tx, e: Errand, set: Partial<Chat>): Errand =>
  change(t, e.id, p.clock.now(), { plan: { ...e.plan, chat: { ...chatOf(e), ...set } } });

/** Of one chat one question is open at a time, and that of the desk goes before one of ours. */
export function takesOther(t: Tx, e: Errand): void {
  const open = chatOf(e).asks;
  if (open !== undefined) takeBack(t, open.card);
}
/** Both can be answered with words of the owner's own. */
const about = (e: Errand, { prompt, options }: Pick<QuestionCard, 'prompt'> & { options: string[] }) => ({
  ...{ asks: e.id, prompt, options, allowFreeText: true as const, kept: { errandId: e.id } },
  ...{ threadId: e.threadId, runId: e.runId, labels: e.labels },
});

/** They ask whether a person or a program writes to them. No bot answers that, so the owner has it at once (R-547). */
export function askWho(p: ErrandParts, t: Tx, e: Errand, question: string): Errand {
  const { asks, ready } = chatOf(e);
  // They ask it once more while the owner is at it, or while the answer is on its way.
  if (asks?.is === 'who' || ready?.by === 'owner') return e;
  takesOther(t, e);
  const body = whoWritesCard(question, { to: outsideName(hostOf(e), 100) });
  const card = putQuestion(t, { kind: WHO_WRITES_CHAT, ...about(e, body) });
  // What was to be said next was no answer to this, whoever has allowed it.
  return withChat(p, t, e, { asks: { is: 'who', card }, ready: undefined });
}
/** Shows the owner a message before it goes out, with what the desk said last. */
export function askWhether(p: ErrandParts, t: Tx, e: Errand, o: { text: string; why: string }): Errand {
  const last = chatOf(e).log.findLast((l) => l.by === 'desk')?.text;
  const said = last === undefined ? '' : `They wrote: ${quoted(last)} `;
  const prompt = `The support chat at ${outsideName(hostOf(e), 100)}. ${said}${o.why} Shall this be sent in your name: “${insideQuotes(o.text)}”? You can also write here what is to be said instead.`;
  takesOther(t, e);
  const card = putQuestion(t, { kind: SAY, ...about(e, { prompt, options: [SEND_IT, NOT_THIS] }) });
  return withChat(p, t, e, { asks: { is: 'say', text: o.text, card } });
}

const errandIn = (r: Reader, { errandId }: JsonObject): Errand | null =>
  typeof errandId === 'string' ? findErrand(r, errandId) : null;
/** Both are answered by the owner alone, while the chat goes on. `then`: what their answer makes of it. */
function answeredBy(
  p: ErrandParts,
  then: (t: Tx, e: Errand, answer: string, was: Chat['asks']) => void,
): QuestionKind {
  return {
    takes: (t, _q, c) => {
      // A script can have a command line in its hand, and then no person has said it.
      const isTheirs = t.prepare(`SELECT 1 AS n FROM devices WHERE ${IN_HAND} AND id = ?`).get([c.deviceId]);
      if (isTheirs === undefined)
        throw new XinuError(
          'policy_blocked',
          'only the owner answers this, in the app on a device of theirs',
        );
    },
    over: (r, { kept, cardId }: CodeQuestion) => {
      const e = errandIn(r, kept);
      const isOpen = e?.state === 'running' && e.plan.chat?.asks?.card === cardId;
      return isOpen ? null : 'That chat is over, so nothing was written there.';
    },
    act: (t, _card, { answer, kept }) => {
      const e = errandIn(t, kept);
      if (e !== null) then(t, withChat(p, t, e, { asks: undefined }), answer, chatOf(e).asks);
    },
  };
}
/** In `wire`: what follows when the owner answers one of them. */
export function onChatAnswers(p: ErrandParts): void {
  onQuestion(
    WHO_WRITES_CHAT,
    answeredBy(p, (t, e, answer) => {
      if (answer !== TAKE_OVER) {
        wake(p, t, withChat(p, t, e, { ready: { text: answer.trim(), by: 'owner' } }));
        return;
      }
      const outcome = { said: 'you write in the chat yourself from here on' };
      const over = end(p, t, e, { state: 'handed_over', step: 'handed_over', more: { outcome } });
      wake(p, t, over, 'discarded');
    }),
  );
  onQuestion(
    SAY,
    answeredBy(p, (t, e, answer, was) => {
      const text = answer === SEND_IT ? was?.text : undefined;
      if (text !== undefined) return void wake(p, t, withChat(p, t, e, { ready: { text, by: 'bot' } }));
      const isNo = answer === NOT_THIS;
      const word = isNo ? 'Do not send that message.' : answer.trim();
      // Their own words can be said there from here on. What was asked stays the bot's, also when they said yes to it.
      const given = [...(chatOf(e).given ?? []), ...(isNo ? [] : [word])].slice(-MOST_GIVEN);
      wake(p, t, withChat(p, t, e, { word, given }));
    }),
  );
}
