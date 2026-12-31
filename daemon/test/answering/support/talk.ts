import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { DraftCard, JsonObject, MandateChangeAnswer, MandateOffer } from '@xinu/proto';
import { finds, says } from '../../kept/talk.ts';
import { samAtWork } from '../../support/fake-auth/profiles.ts';
import type { Mail } from '../../support/fake-mail/box.ts';
import { proofLines } from '../../support/fake-mail/index.ts';
import { textOf } from '../../support/loop-lab.ts';
import { type MailDaemon, allowMail, mailDaemon } from '../../support/mail-daemon.ts';
import { DANA, WROTE, knowsDana } from '../../support/mail-desk.ts';
import { mandateApp } from '../../support/mandate-app.ts';
import { until } from '../../support/model-lab.ts';
import { pastUndo } from '../../support/past-undo.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const AIM = 'Dana hears where the key is and when the plan comes';
export { DANA, KIM } from '../../support/mail-desk.ts';

export interface Talk extends MailDaemon {
  account: string;
  /** What the bot does next, request by request. With nothing left it ends its work. */
  turns: Turn[];
  /** What stands in its next answers, in the place of the usual words. */
  words: string[];
  /** Which numbered figures an isolated reading of the owner's words approves. */
  readings: string[];
  /** Dana writes in the conversation. */
  comes(id: string, text: string, more?: Partial<Mail>): void;
  /** The bot is to write an answer. `more`: what else its call says. */
  answers(more?: JsonObject, ...then: Turn[]): void;
  /** The owner asks for it in a chat of Work, and a sheet lies before them. */
  asks(more?: JsonObject): Promise<MandateOffer>;
  signs(offer: MandateOffer): Promise<MandateChangeAnswer>;
  /** So many of the bot's firings are over. The time in which the owner could take an answer back passes at once. */
  over(n: number): Promise<unknown[]>;
  /** The watcher has had its time to look again, so often. */
  looks(times?: number): Promise<void>;
  /** The drafts that wait for the owner. */
  waiting(): DraftCard[];
  questions(): { id: string; body: string }[];
  log(): string;
}

/** The owner has a mail of Dana at work, whom their voice for customers knows. Nothing has been signed for a bot. */
export async function talk(t: TestContext): Promise<Talk> {
  const turns: Turn[] = [];
  const words: string[] = [];
  const readings: string[] = [];
  const x = await mailDaemon(
    t,
    (seen) =>
      /^OWNER FIGURES/m.test(textOf(seen))
        ? says(JSON.stringify({ text: readings.shift() ?? 'none', missing: [] }))
        : /^BRIEF /m.test(textOf(seen))
          ? says(JSON.stringify({ text: words.shift() ?? WROTE, missing: [] }))
          : ((seen.tools.length > 0 ? turns.shift() : undefined) ?? says('Done.')),
    { spaces: ['personal', 'work'], answersAlone: true },
  );
  const { d, mails } = x;
  const log = (): string => d.lines.slice(-12).join('');
  for (const part of ['scheduler', 'triggers', 'mail', 'voices', 'outbound', 'answering'])
    assert.equal(await d.host.need(part), 'ready', log());
  const { mail: account } = await x.connect('google', samAtWork, 'work');
  await allowMail(x, 'google', samAtWork, account);
  knowsDana(d);
  const app = mandateApp(d, d.phone);
  const comes: Talk['comes'] = (id, text, more = {}) =>
    void mails.box(samAtWork).put({
      ...{ id, thread: 't-1', at: d.host.clock.now(), subject: 'The key', text },
      ...{ headers: proofLines('google', 'firm.example'), ...more },
    });
  comes('m-1', 'Where is the key?', { at: d.host.clock.now() - HOUR });
  const firings = (): unknown[] =>
    d
      .rows("SELECT state FROM occurrences WHERE automation GLOB 'answers-*' ORDER BY id")
      .map((r) => r['state']);
  return {
    ...{ ...x, account, turns, words, readings, comes, log },
    answers(more = {}, ...then) {
      const args = {
        ...{ op: 'draft', channel: 'mail', brief: 'the key is at the front desk', intent: 'send_if_allowed' },
        ...{ recipients: [{ handle: DANA }], ...more },
      };
      turns.push(
        { events: [{ tool_call: { name: 'draft_message', args } }, { stop: 'tool_calls' }] },
        ...then,
        says('Done.'),
      );
    },
    async asks(more = {}) {
      const ref = { channel: 'mail', account, threadId: 't-1', messageId: 'm-1' };
      turns.push(
        finds('mail', 'read', { ref }),
        finds('keep_answering', 'start', { aim: AIM, thread: ref, ...more }),
        says('Sign the sheet, and I answer Dana for you.'),
      );
      const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
      const { id } = thread as { id: string };
      assert.equal(await d.ask(id, 'Answer Dana for me until they have the plan.'), 'succeeded', log());
      const [card] = d.rows("SELECT body FROM cards WHERE kind = 'mandate' AND thread_id = ?", id);
      assert.ok(card !== undefined, `there is no sheet: ${log()}`);
      const { offers } = JSON.parse(String(card['body'])) as { offers: MandateOffer[] };
      return offers[0] ?? assert.fail('there is nothing to sign');
    },
    async signs(offer) {
      const [made] = await app.confirm(app.sign(offer));
      return made ?? assert.fail('nothing was signed');
    },
    async over(n) {
      const areOver = until(`${n} are over`, () => {
        const all = firings();
        return all.length >= n && !all.some((s) => s === 'due' || s === 'running');
      });
      await pastUndo(d, areOver).catch((error: unknown) => {
        const runs = d.rows("SELECT state, needs FROM runs WHERE automation GLOB 'answers-*'");
        assert.fail(`${String(error)}: ${JSON.stringify({ firings: firings(), runs })}\n${log()}`);
      });
      return firings();
    },
    async looks(times = 1) {
      const at = (): unknown =>
        d.rows("SELECT next_at FROM watches WHERE source = 'registered:conversation'")[0]?.['next_at'];
      for (let n = 0; n < times; n += 1) {
        const before = at();
        await d.waited(2 * MINUTE + 1000);
        await until('it has looked again', () => at() !== before);
      }
    },
    waiting: () =>
      d
        .rows("SELECT body FROM cards WHERE kind = 'draft' AND state = 'open' ORDER BY rowid")
        .map((c) => JSON.parse(String(c['body'])) as DraftCard),
    questions: () =>
      d
        .rows("SELECT id, body FROM cards WHERE kind = 'question' AND state = 'open' ORDER BY rowid")
        .map((c) => ({ id: String(c['id']), body: String(c['body']) })),
  };
}
