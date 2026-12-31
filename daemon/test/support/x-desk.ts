import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type {
  CardRecord,
  DraftCard,
  HandoffAnswer,
  JsonObject,
  PrepareAnswer,
  SeriesApprovalBody,
  SeriesMember,
} from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { turnOn } from './choice.ts';
import { alex, sam } from './fake-auth/profiles.ts';
import type { FakePost, FakeRequest, FakeX } from './fake-x/index.ts';
import { textOf } from './loop-lab.ts';
import { askedOnceRead, sameInternet } from './mail-daemon.ts';
import { mandateApp } from './mandate-app.ts';
import { until } from './model-lab.ts';
import { ownTexts } from './own-texts.ts';
import { Refused, type ScriptedDevice } from './scripted-client.ts';
import type { Turn } from './scripted-provider/script.ts';
import type { WholeDaemon } from './whole-daemon.ts';
import { type XDaemon, says, xDaemon } from './x-daemon.ts';

/** After it the time to take a send back is over. */
export const UNDO_MS = 10_500;
type User = ReturnType<FakeX['person']>;
export type Shown = DraftCard & { cardId: string; cardState: string };
export interface About {
  /** The post that it answers. */
  answers?: string;
  /** The own post that it corrects. */
  corrects?: string;
  /** The bot asks to have it sent without the owner, where that is allowed. */
  goes?: true;
}
export interface XDesk extends XDaemon {
  /** The account at X, which may write. */
  account: string;
  /** The owner, and somebody else. */
  me: User;
  other: User;
  /** Texts that are written where a brief asks for them, so that one order can be for several. */
  texts: string[];
  /** The bot writes just this onto a card, asked for with these `words` of the owner. */
  draft(text: string, about?: About, words?: string): Promise<Shown>;
  card(s: Pick<Shown, 'cardId'>): Shown;
  cards(): Shown[];
  /** One tap on "Send": the phone prepares what its editor holds, and signs what came back. */
  tap(s: Shown, text?: string): Promise<PrepareAnswer>;
  prepare(s: Shown, text?: string): Promise<PrepareAnswer>;
  /** The time to take it back is over, and everything that can go has gone. */
  out(): Promise<void>;
  /** The whole way of one post. Gives its card as it is then. */
  post(text: string, about?: About): Promise<Shown>;
  /** "Open in X". */
  open(s: Shown, by?: ScriptedDevice): Promise<HandoffAnswer>;
  /** "It is there", or "It is not there". */
  settle(actionId: string, outcome: 'confirmed' | 'failed'): Promise<unknown>;
  stateOf(actionId: string): string;
  /** The daemon as a program of its own, with the same internet. */
  process(env?: NodeJS.ProcessEnv): ReturnType<WholeDaemon['asProcess']>;
}

/** What the bot asks for to write one post. */
export const drafts = (account: string, text: string, about: About = {}): Turn => {
  const postId = about.answers ?? about.corrects;
  const args = {
    ...{ op: 'draft', channel: 'x', recipients: [], brief: text },
    ...(about.goes === undefined ? {} : { intent: 'send_if_allowed' }),
    ...(postId === undefined
      ? {}
      : {
          thread: {
            ...{ channel: 'x', account, postId },
            ...(about.corrects === undefined ? {} : { as: 'correction' }),
          },
        }),
  } as JsonObject;
  return { events: [{ tool_call: { name: 'draft_message', args } }, { stop: 'tool_calls' }] };
};

/** An account at X that may write, and a bot that puts a post on a card, word for word. */
export async function xDesk(
  t: TestContext,
  o: Parameters<typeof xDaemon>[2] = {},
  answers?: Parameters<typeof xDaemon>[1],
): Promise<XDesk> {
  let writes = '';
  const texts: string[] = [];
  const x = await xDaemon(
    t,
    (seen) => {
      const brief = /^BRIEF .*$/m.exec(textOf(seen))?.[0];
      const text = texts.find((one) => brief?.includes(one)) ?? writes;
      return brief === undefined ? answers?.(seen) : says(JSON.stringify({ text, missing: [] }));
    },
    o,
  );
  const { d } = x;
  const [me, other] = [x.x.person(sam), x.x.person(alex)];
  const account = await x.connect(sam, { use: 'read_write' });
  assert.equal(await d.host.need('outbound'), 'ready', d.lines.slice(-8).join(''));
  const found = (where: string, ...values: string[]): Shown[] =>
    d
      .rows(`SELECT id, state, body FROM cards WHERE kind = 'draft' AND ${where} ORDER BY rowid`, ...values)
      .map((row) => ({
        ...(JSON.parse(String(row['body'])) as DraftCard),
        ...{ cardId: String(row['id']), cardState: String(row['state']) },
      }));
  const desk: XDesk = {
    ...{ ...x, account, me, other, texts },
    async draft(text, about, words = 'Write this for X.') {
      writes = text;
      const { thread, state, heard } = await x.talk([drafts(account, text, about)], words);
      const [made] = found('thread_id = ?', thread);
      return made ?? assert.fail(`${state}: ${heard}\n${d.lines.slice(-8).join('')}`);
    },
    card: ({ cardId }) => found('id = ?', cardId)[0] ?? assert.fail('there is no such card'),
    cards: () => found('1 = 1'),
    prepare: (s, text = s.text) => prepare(d, s, text),
    async tap(s, text = s.text) {
      const p = await prepare(d, s, text);
      await sign(d, p);
      return p;
    },
    async out() {
      await d.waited(UNDO_MS);
      const busy = "SELECT id FROM actions WHERE state IN ('approved', 'dispatched')";
      await until('everything has gone', () => d.rows(busy).length === 0, 30_000);
    },
    async post(text, about) {
      const s = await desk.draft(text, about);
      await desk.tap(s, text);
      await desk.out();
      return desk.card(s);
    },
    open: async (s, by = d.phone) =>
      (await by.answer(s.cardId, { action: 'handoff', rev: s.rev })) as unknown as HandoffAnswer,
    settle: (id, outcome) => settle(d, id, outcome),
    stateOf: (id) => String(d.rows('SELECT state FROM actions WHERE id = ?', id)[0]?.['state']),
    process(env = {}) {
      const folder = join(dirname(d.root), 'authority');
      mkdirSync(folder, { recursive: true });
      return d.asProcess({ ...sameInternet(x.web, folder), ...env });
    },
  };
  return desk;
}

async function prepare(
  { phone }: Pick<WholeDaemon, 'phone'>,
  { draftId, rev, target }: Pick<Shown, 'draftId' | 'rev' | 'target'>,
  text: string,
): Promise<PrepareAnswer> {
  const body = { rev, text, target: target as unknown as JsonObject };
  return (await phone.change('POST', `/drafts/${draftId}/prepare`, body)) as unknown as PrepareAnswer;
}
/** The one yes to what was prepared. `members`: what a phone signs that saw another series. */
export async function sign(
  d: Pick<WholeDaemon, 'phone' | 'approve'>,
  p: PrepareAnswer,
  members?: SeriesMember[],
): Promise<void> {
  if (p.series === undefined) {
    const digestInput = canonicalJson({ ...p.content });
    await d.approve({ ...p, digestInput } as unknown as Parameters<WholeDaemon['approve']>[0]);
    return;
  }
  const { phone } = d;
  const key = phone.approve ?? assert.fail('this device cannot approve');
  const { expiresAt, epoch, policyVersion, earlier } = p;
  const said: SeriesApprovalBody = {
    ...{ v: 1, kind: 'approval_series', seriesId: p.series.seriesId, decision: 'once' },
    members: members ?? p.series.members.map(({ actionId, digest }) => ({ actionId, digest })),
    ...{ expiresAt, epoch, policyVersion, deviceId: phone.id, nonce: phone.nonce() },
    ...(earlier.length === 0 ? {} : { despite: earlier.map((e) => e.id) }),
  };
  const body = canonicalJson(said as unknown as JsonObject);
  await phone.change('POST', `/actions/${p.actionId}/decision`, {
    decision: 'once',
    authority: { kind: 'approval', body, keyId: key.keyId, signature: key.sign(body) },
  });
}
export const settle = (
  { phone }: Pick<WholeDaemon, 'phone'>,
  actionId: string,
  outcome: 'confirmed' | 'failed',
): Promise<unknown> =>
  phone.change('POST', `/actions/${actionId}/resolve`, {
    authority: phone.own({ kind: 'resolve', actionId, outcome }) as unknown as JsonObject,
  });

/** As the phone has it, once it fits. A daemon in a process of its own keeps its database to itself. */
export async function onPhone(
  { phone }: Pick<WholeDaemon, 'phone'>,
  cardId: string,
  what: string,
  fits: (s: Shown) => boolean,
): Promise<Shown> {
  for (const end = performance.now() + 90_000; performance.now() < end; await wait(50)) {
    await phone.sync();
    const card = (phone.applied() as unknown as { payload: { card?: CardRecord } }[])
      .flatMap(({ payload: { card: c } }) => (c?.kind === 'draft' && c.id === cardId ? [c] : []))
      .at(-1);
    if (card === undefined) continue;
    const now: Shown = { ...card.body, cardId, cardState: card.state };
    if (fits(now)) return now;
  }
  return assert.fail(`the phone never showed ${what}`);
}

export const isPosting = (r: FakeRequest): boolean => r.method === 'POST' && r.path.startsWith('/2/tweets');
export const postings = (x: Pick<FakeX, 'requests'>): number => x.requests.filter(isPosting).length;
/** What stands on the owner's account, the oldest first. */
export const standing = (x: Pick<XDesk, 'x' | 'me'>): string[] =>
  x.x.standing(x.me).map((p: FakePost) => p.text);
/** A run that paused for this draft cannot take another turn until the owner deals with it. */
export function waitsForDraft({ d }: XDesk, { draftId }: Shown): void {
  const run = d.host.port('drafts').get(draftId).runId;
  const [row] = d.rows('SELECT state, needs, wait_ref FROM runs WHERE id = ?', run);
  assert.deepEqual(
    [row?.['state'], row?.['needs'], row?.['wait_ref']],
    ['needs_owner', 'draft_review', draftId],
  );
}

/** It is refused with this code, and the refusal is given back. */
export async function refused(work: Promise<unknown>, code: string): Promise<Refused> {
  const e: unknown = await work.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(e instanceof Refused)) throw new Error(`it was not refused with ${code}`, { cause: e });
  assert.equal(e.code, code, e.message);
  return e;
}

/** The owner signs this on the phone. */
export async function signs({ d }: XDesk, kind: string, key: string, value: string): Promise<void> {
  const {
    pendingId = '',
    diffDigest = '',
    policyVersion = 0,
  } = await askedOnceRead(d.phone, [{ kind, key, value }]);
  const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
}

export async function fullAccess(x: XDesk): Promise<void> {
  // No list of this build turns on any sending yet. Here it does, so that what the owner chose for each kind counts.
  const list = x.d.host.port('accessManifest');
  const covers = list.covers.bind(list);
  list.covers = (digest, tool, op, reach) =>
    (tool === 'draft_message' && op === 'send') || covers(digest, tool, op, reach);
  assert.ok(!list.sheet().off.some((l) => /^Posting on X/.test(l)));
  await turnOn(x.d);
}

/** They sign that the bot may post from this account. */
export async function allows(d: WholeDaemon, account: string): Promise<void> {
  const sheets = mandateApp(d, d.phone);
  const subject = { kind: 'account', account };
  const offer = await sheets.stage({
    ...{ space: 'personal', everyday: true },
    add: [{ tool: 'draft_message', operation: 'send', subject }],
  });
  await sheets.confirm(sheets.sign(offer));
}
/** The voice knows five texts of the owner, as many as anything needs that goes out without their tap. */
export const knowsVoice = (d: WholeDaemon): void =>
  d.store.tx((t) => {
    const files = Object.entries(ownTexts()).map(([path, own]) => ({
      path: path.replace('work-partner', 'personal-neutral').replace('mail-new', 'x'),
      text: own.replace('channel: mail\naudience: customer', 'channel: x'),
    }));
    const actor = { kind: 'system', job: 'test' } as const;
    d.host.port('homeRepo').commitIn(t, { verb: 'edit', files, origin: 'owner', actor });
  });
