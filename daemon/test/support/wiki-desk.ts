import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, WikiAnswer, WikiKind, WikiPageView } from '@xinu/proto';
import { sam } from './fake-auth/profiles.ts';
import type { MailBox } from './fake-mail/box.ts';
import { proofLines } from './fake-mail/index.ts';
import { textOf } from './loop-lab.ts';
import { type MailDaemon, mailDaemon } from './mail-daemon.ts';
import { until } from './model-lab.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import type { WholeDaemon } from './whole-daemon.ts';

const DAY = 24 * 60 * 60_000;

/** The owner signs what the wiki of a space is kept from, or that there is none. */
export async function signWiki(
  { phone }: Pick<WholeDaemon, 'phone'>,
  kinds: WikiKind[] | null,
  space = 'personal',
): Promise<void> {
  const items = [
    { kind: 'thing_setting', key: `wiki.${space}`, value: kinds === null ? null : { v: 1, kinds } },
  ] as unknown as JsonObject[];
  const asked = await phone.change('POST', '/policy/pending', { items });
  const { pendingId = '', diffDigest = '', policyVersion = 0 } = asked as Record<string, never>;
  const authority = phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await phone.change('POST', '/policy/confirm', { authority: { ...authority } });
}

/** Whether a request to a model is one for a page. */
export const isForPage = (seen: Seen): boolean => /^The page is about the /m.test(textOf(seen));
export interface PageAsk {
  title: string;
  /** The short names of the lines and of the sources, with what stands behind them. */
  lines: { name: string; text: string }[];
  sources: { name: string; by: string; day: string; text: string }[];
}
export function askedOf(seen: Seen): PageAsk {
  const text = textOf(seen);
  return {
    title: /^The page is about the \w+ "(.*)"\./m.exec(text)?.[1] ?? '',
    lines: [...text.matchAll(/^(L\d+) \| [^|\n]+ \| (.*)$/gm)].map(([, name = '', words = '']) => ({
      name,
      text: words,
    })),
    sources: [
      ...text.matchAll(/<source id="(S\d+)" kind="\w+" by="([^"]*)" day="([^"]*)">\n([\s\S]*?)\n<\/source>/g),
    ].map(([, name = '', by = '', day = '', words = '']) => ({ name, by, day, text: words })),
  };
}
export const draftTurn = (add: JsonObject[], drop: JsonObject[] = []): Turn => ({
  events: [{ text: JSON.stringify({ add, drop }) }, { stop: 'end' }],
});
/** A writer that puts the last line of each source on the page as it stands, so a test sees what came from where. */
export const copies = ({ sources }: PageAsk): Turn =>
  draftTurn(
    sources.map((s) => ({
      ...{
        section: 'history',
        text: s.text.trim().split('\n').at(-1) ?? '',
        sources: [s.name],
        against: null,
      },
    })),
  );

/** Two mails of the owner to Dana on two dates, and one answer whose sender the provider vouches for. */
export function danaAndSam(box: MailBox, now = Date.now()): void {
  box.sent({ id: 's-1', thread: 't-1', at: now - 6 * DAY, subject: 'The boat', text: 'Can you build it?' });
  box.put({
    ...{ id: 'm-1', thread: 't-1', at: now - 5 * DAY, subject: 'Re: The boat' },
    ...{ text: 'The hull takes nine weeks.', headers: proofLines('google', 'firm.example') },
  });
  box.sent({
    id: 's-2',
    thread: 't-1',
    at: now - 4 * DAY,
    subject: 'Re: The boat',
    text: 'Then please begin.',
  });
}
/** Somebody has worked here, so that the night has a place for what it costs, and the mail is connected. */
export async function wikiDesk(
  x: MailDaemon,
  space = 'personal',
  more: string[] = [],
): Promise<{ account: string }> {
  danaAndSam(x.mails.box(sam));
  const { mail: account } = await x.connect('google', sam, space, more);
  await x.d.ask(await x.d.thread(), 'Good morning.');
  return { account };
}

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export interface WikiLab extends MailDaemon {
  /** Turns of the bot. Without one it says "Fine.". */
  next: Turn[];
  /** The requests for a page, in their order. */
  asks: PageAsk[];
  get<T>(path: string): Promise<T>;
  /** The night comes, and its job has ended. */
  night(): Promise<void>;
  page(title: string, space?: string): Promise<WikiPageView>;
  /** What a card with this code says, the newest first. */
  told(code: string): string[];
  /** The owner sends this with the files, and the run has ended. */
  send(thread: string, text: string, files?: { name: string; text: string }[]): Promise<void>;
  /** The owner says it, and the bot does this one thing with the wiki. `answer`: what the tool then says, when it is a no. */
  does(
    thread: string,
    text: string,
    order: [operation: 'start' | 'name' | 'add', args: JsonObject],
    files?: { name: string; text: string }[],
    answer?: RegExp,
  ): Promise<void>;
}
export async function wikiLab(
  t: TestContext,
  o: {
    writes?: (ask: PageAsk) => Turn;
    spaces?: string[];
    reads?: boolean;
    /** What is on its Mac, such as invented texts. */
    on?: Pick<NonNullable<Parameters<typeof mailDaemon>[2]>, 'fixtures' | 'switches'>;
  } = {},
): Promise<WikiLab> {
  const { writes = copies, spaces, reads = false, on = {} } = o;
  const next: Turn[] = [];
  const asks: PageAsk[] = [];
  const x = await mailDaemon(
    t,
    (seen) => {
      if (isForPage(seen)) {
        const ask = askedOf(seen);
        asks.push(ask);
        return writes(ask);
      }
      // The reader of memory, which finds nothing here.
      return seen.schema === null ? (next.shift() ?? says('Fine.')) : says('{"items":[]}');
    },
    { ...on, ...(spaces === undefined ? {} : { spaces }), ...(reads ? { background: true } : {}) },
  );
  const { d } = x;
  assert.equal(await d.host.need('wiki'), 'ready', d.lines.slice(-8).join(''));
  const nights = (): number => d.lines.filter((l) => l.includes('wiki.night')).length;
  const send: WikiLab['send'] = async (thread, text, files = []) => {
    const blocks: JsonObject[] = [{ type: 'text', text, inputKind: 'typed' }];
    for (const f of files) {
      const bytes = new TextEncoder().encode(f.text);
      const kept = await d.phone.raw('POST', '/blobs', bytes, {
        headers: { 'content-type': 'application/octet-stream' },
      });
      blocks.push({
        ...{ type: 'attachment', blob: (kept.body as { sha256: string }).sha256, size: bytes.length },
        ...{ name: f.name, mediaType: 'text/plain', inputKind: 'attached' },
      });
    }
    const { runId } = (await d.phone.change('POST', `/threads/${thread}/messages`, {
      blocks: blocks as unknown as Json,
    })) as { runId: string };
    assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-8).join(''));
  };
  const get = async <T>(path: string): Promise<T> => (await d.phone.call('GET', path)) as unknown as T;
  return {
    ...{ ...x, next, asks, get },
    async night() {
      const before = nights();
      await d.waited(DAY);
      await until('the night is over', () => nights() > before);
    },
    async page(title, space = 'personal') {
      const { pages } = await get<WikiAnswer>(`/wiki/${space}`);
      const id = pages.find((p) => p.title === title)?.id ?? assert.fail(`no page ${title}`);
      return get<WikiPageView>(`/wiki/${space}/pages/${id}`);
    },
    told: (code) =>
      d
        .rows("SELECT body FROM cards WHERE kind = 'notice' ORDER BY rowid DESC")
        .map((c) => JSON.parse(String(c['body'])) as { code: string; text: string })
        .flatMap((c) => (c.code === code ? [c.text] : [])),
    send,
    async does(thread, text, [operation, args], files = [], answer) {
      const asked = d.script.seen.length;
      const use = { op: 'call', name: 'wiki', operation, args };
      next.push(
        { events: [{ tool_call: { name: 'tool_call', args: use } }, { stop: 'tool_calls' }] },
        says('Done.'),
      );
      await send(thread, text, files);
      const told = d.script.seen.slice(asked).map(textOf).join('\n');
      if (answer !== undefined) assert.match(told, answer);
    },
  };
}
