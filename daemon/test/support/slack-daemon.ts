import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type {
  AccountsAnswer,
  DraftCard,
  Json,
  JsonObject,
  OAuthStart,
  PrepareAnswer,
  SignInAnswer,
} from '@xinu/proto';
import { slackConversationKey, slackStartsKey } from '../../src/policy/slack-items.ts';
import { SLACK_CLIENT } from './connections-start.ts';
import { PROFILES, sam, startAuth } from './fake-auth/profiles.ts';
import type { FakeAuth } from './fake-auth/server.ts';
import { FakeSlack, acorn } from './fake-slack/index.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import { textOf } from './loop-lab.ts';
import { askedOnceRead, mayConnect, tapSend } from './mail-daemon.ts';
import { until } from './model-lab.ts';
import { type Seen, type Turn, nothingToKeep } from './scripted-provider/script.ts';
import { systemClock } from '../../src/clock.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const UNDO_MS = 10_000;
/** What the bot writes for the owner. */
export const WROTE = 'The key is at the front desk.';
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
export const slackCall = (operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'slack', operation, args });

export type Shown = DraftCard & { cardId: string; cardState: string };
export interface SlackDaemon {
  d: WholeDaemon;
  web: FixtureWeb;
  auth: FakeAuth;
  there: FakeSlack;
  account: string;
  /** What the model says next. The writer of drafts is answered beside it, with `WROTE`. */
  next: Turn[];
  /** Everything that the model was given. */
  given(): string;
  /** The owner signs in once more, for posting this time. */
  mayPost(): Promise<void>;
  /** The owner signs a setting of this account. */
  sign(of: 'starts_work' | { in: string }, value: Json): Promise<void>;
  /** The bot drafts an answer to this message, or a new post without one. */
  draft(
    conversation: string,
    thread?: { ts: string; threadTs?: string; conversation?: string },
  ): Promise<Shown>;
  cards(): Shown[];
  now(s: Shown): Shown;
  /** One tap on "Send", and the time for Undo is over. */
  send(s: Shown, text?: string): Promise<PrepareAnswer>;
  tap(s: Shown, text?: string): Promise<PrepareAnswer>;
  notices(code: string): string[];
}

/** What a daemon that is a program of its own asks beside its chats, as its memory works too. It takes nothing of `next`. */
const besideIt = (seen: Seen): Turn | undefined =>
  seen.tools.length === 0 ? (nothingToKeep(seen) ?? says('Done.')) : undefined;

async function consentSlack(
  { phone }: Pick<WholeDaemon, 'phone'>,
  auth: FakeAuth,
  id: string,
  more: JsonObject = {},
): Promise<void> {
  const start = await phone.change('POST', `/accounts/${id}/oauth/start`, {
    ...{ redirect: { kind: 'loopback', port: 49391 }, ...more },
  });
  const back = auth.consent((start as unknown as OAuthStart).url, { as: sam });
  const finish = async (body: JsonObject): Promise<SignInAnswer> =>
    (await phone.change('POST', `/accounts/${id}/oauth/finish`, body)) as unknown as SignInAnswer;
  const said = await finish(back);
  const done =
    said.status === 'pending_identity'
      ? await finish({ choiceId: said.choiceId ?? '', choice: 'keep' })
      : said;
  assert.equal(done.status, 'connected', JSON.stringify(done));
}
/** What the owner does on the phone to connect their Slack. Gives the id of the account. */
export async function connectSlack(
  { phone }: Pick<WholeDaemon, 'phone'>,
  auth: FakeAuth,
  space: string,
): Promise<string> {
  const made = await phone.change('POST', '/accounts', { service: 'slack', space });
  const account = (made as unknown as AccountsAnswer).accounts[0]?.id ?? assert.fail('nothing was made');
  const next = async (): Promise<string | undefined> => {
    const { accounts } = (await phone.call('GET', '/accounts')) as unknown as AccountsAnswer;
    return (accounts.find((a) => a.id === account) ?? assert.fail('the list has no such account')).next;
  };
  for (let n = 0; n < 20 && (await next()) === 'guide'; n += 1) {
    await phone.change('POST', `/secrets/connector.${account}`, { entry: 'client_id', value: SLACK_CLIENT });
    await phone.change('POST', `/accounts/${account}/reauth`, { mode: 'check' });
  }
  await consentSlack({ phone }, auth, account);
  return account;
}

/** The daemon as it ships, with a made-up person whose workspace lies at a stand-in for Slack. */
export async function slackDaemon(
  t: TestContext,
  o: {
    space?: string;
    isConnected?: false;
    answersAlone?: true;
    /** What the model says, by what it was asked alone. Where it has nothing to say, `next` does. */
    answers?: (seen: Seen) => Turn | undefined;
    /** What the writer of drafts writes, when it is not `WROTE`. */
    writes?: () => string;
  } = {},
): Promise<SlackDaemon> {
  const { space = 'personal' } = o;
  const web = await startFixtureWeb(t);
  const auth = startAuth(web, systemClock, PROFILES.slack);
  auth.clients.set(SLACK_CLIENT, null);
  const next: Turn[] = [];
  const answers = (seen: Seen): Turn =>
    /^BRIEF /m.test(textOf(seen))
      ? says(JSON.stringify({ text: o.writes?.() ?? WROTE, missing: [] }))
      : (o.answers?.(seen) ?? besideIt(seen) ?? next.shift() ?? says('Done.'));
  const d = await wholeDaemon(t, answers, {
    ...(o.answersAlone === undefined ? {} : { answersAlone: o.answersAlone }),
    web,
    rules: mayConnect,
    spaces: ['personal', 'work'],
  });
  const there = new FakeSlack(web, auth, () => d.host.clock.now());
  acorn(there, sam);
  for (const name of ['connections', 'slack', 'outbound', 'voices', 'scheduler', 'triggers'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));

  const consent = (id: string, more?: JsonObject): Promise<void> => consentSlack(d, auth, id, more);
  const account = o.isConnected === false ? '' : await connectSlack(d, auth, space);

  const cardsWhere = (where: string, ...p: string[]): Shown[] =>
    d
      .rows(`SELECT id, state, body FROM cards WHERE kind = 'draft' AND ${where} ORDER BY id`, ...p)
      .map((row) => ({
        ...(JSON.parse(String(row['body'])) as DraftCard),
        ...{ cardId: String(row['id']), cardState: String(row['state']) },
      }));
  const x: SlackDaemon = {
    ...{ d, web, auth, there, account, next },
    given: () => d.script.seen.map(textOf).join('\n'),
    mayPost: () => consent(account, { use: 'read_write' }),
    async sign(of, value) {
      const key = of === 'starts_work' ? slackStartsKey(account) : slackConversationKey(account, of.in);
      const asked = await askedOnceRead(d.phone, [{ kind: 'thing_setting', key, value }]);
      const { pendingId = '', diffDigest = '', policyVersion = 0 } = asked;
      const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
      await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
    },
    async draft(conversation, thread) {
      const ref = thread && {
        ...{ channel: 'slack', account, conversation: thread.conversation ?? conversation, ts: thread.ts },
        threadTs: thread.threadTs ?? thread.ts,
      };
      next.push(
        call('draft_message', {
          ...{ op: 'draft', channel: 'slack', brief: 'the key is at the front desk' },
          recipients: [{ handle: conversation }],
          ...(ref === undefined ? {} : { thread: ref }),
        }),
        says('It is on the card.'),
      );
      const made = await d.phone.change('POST', '/threads', { bot: 'primary', space });
      const { id } = made['thread'] as { id: string };
      assert.equal(await d.ask(id, 'Tell them where the key is.'), 'succeeded', d.lines.slice(-8).join(''));
      return cardsWhere('thread_id = ?', id).at(-1) ?? assert.fail(`no draft: ${x.given().slice(-3000)}`);
    },
    cards: () => cardsWhere('1 = 1'),
    now: (s) => cardsWhere('id = ?', s.cardId)[0] ?? assert.fail('there is no such card'),
    tap: (s, text) => tapSend(d, s, text),
    async send(s, text) {
      const answer = await tapSend(d, s, text);
      await d.waited(UNDO_MS + 500);
      await until(
        'it has gone, or it has not',
        () =>
          !['approved', 'dispatched', 'prepared'].includes(
            String(d.rows('SELECT state FROM actions WHERE id = ?', answer.actionId)[0]?.['state']),
          ),
      );
      return answer;
    },
    notices: (code) =>
      d
        .rows("SELECT body FROM cards WHERE kind = 'notice' ORDER BY id")
        .map((row) => JSON.parse(String(row['body'])) as { code: string; text: string })
        .flatMap((n) => (n.code === code ? [n.text] : [])),
  };
  return x;
}
