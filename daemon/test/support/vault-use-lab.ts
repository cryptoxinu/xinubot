import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { ApprovalCard, JsonObject, VaultEnvelopeAnswer, VaultOffer } from '@xinu/proto';
import { canonicalJson, sha256Hex, verifySignature } from '@xinu/proto/signing';
import type { OpenTab } from '../../src/browser/tabs.ts';
import type { SignInFailure } from '../../src/browser/types.ts';
import type { CheckoutOptions } from '../../src/checkout/module.ts';
import { findRow } from '../../src/connections/rows.ts';
import { type CodeReader, type SentCode, codeRule, signInOf } from '../../src/connectors/shared/codes.ts';
import { type FillOrder, type Filled, type Released, stepOf } from '../../src/credentials/fill.ts';
import type { Reader } from '../../src/engine/rows.ts';
import { documentsModule } from '../../src/documents/module.ts';
import type { DaemonModule, Host } from '../../src/host.ts';
import { NONE } from '../../src/tools/labels.ts';
import { coreShellModule } from '../../src/tools/shell/module.ts';
import { vaultUseModule } from '../../src/vault/use/module.ts';
import { FixtureChannel } from '../fakes/fixture-channel.ts';
import { openSites, testChrome } from './browser-lab.ts';
import type { InventedTexts } from './fake-texts.ts';
import { textOf as sealedText, wrapOf } from './fake-vault.ts';
import type { FixtureWeb } from './fixture-web.ts';
import { textOf } from './loop-lab.ts';
import { mayConnect } from './mail-daemon.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { plainRunner } from './plain-runner.ts';
import { ON_MAC } from './sandbox-lab.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { filesIn, withTables } from './spellings.ts';
import { fakeTool, words } from './tool-start.ts';
import { PairOfKeys, sealFor } from './vault-keys.ts';
import { type VaultOwner, vaultOwner } from './vault-owner.ts';
import { mailModule, withChannels } from './voices-with-channels.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const SHOP = 'https://shop.example.com';
export const NAME = 'canary-robin@example.com';
export const PASSWORD = 'canary-7312-Quill&x';
export const MADE_UP = 'canary-robin-zebra-heron';
const FLOW = [stepOf('/login', ['mail', 'pass'])];

type Went = 'ok' | 'code' | Exclude<SignInFailure, 'needs_code' | 'to_confirm'>;
/** The page that a login goes into, which the test plays: nothing of a Chrome is here. */
export interface PlayedPage {
  /** What the site makes of the login. */
  answers: Went;
  /** The code that it takes after the password. */
  code: string;
  typed: Record<string, string>[];
  /** Its sign-in looks as it did the last time. */
  flow: string[];
  /** The site shows who is signed in, so nobody has to say it. */
  showsWho: boolean;
  /** Runs when the login is in the page, before the site answers. */
  sent: () => Promise<void>;
}

const newPage = (): PlayedPage => ({
  ...{ answers: 'ok', code: '', typed: [], flow: FLOW, showsWho: true, sent: () => Promise.resolve() },
});

/** As `Fill` goes about it: it looks, asks for the login, asks once more whether it may, tells, and types. */
function played(page: PlayedPage) {
  const no = (reason: SignInFailure): Filled => ({ result: { ok: false, reason: reason as 'denied' } });
  return {
    async run(o: FillOrder): Promise<Filled> {
      const over = (d: Filled): Filled => {
        o.over?.(d);
        return d;
      };
      const take = async (
        release: () => Promise<Released | { refused: SignInFailure }>,
        next: () => Promise<Filled> | Filled,
      ): Promise<Filled> => {
        const given = await release();
        if ('refused' in given) return over(no(given.refused));
        const halted = o.halted?.() ?? null;
        if (halted !== null) return over(no(halted));
        o.sending?.();
        page.typed.push(
          Object.fromEntries(given.fields.map((f) => [f.name, new TextDecoder().decode(f.value)])),
        );
        given.wipe();
        await page.sent();
        return next();
      };
      const isIn = (): Filled => {
        if (!page.showsWho) return over({ result: { ok: false, reason: 'to_confirm' }, flow: page.flow });
        const { account, binding } = o.site;
        return over({
          result: { ok: true, how: 'owner' },
          flow: page.flow,
          seen: { account, binding, who: null },
        });
      };
      const halted = o.halted?.() ?? null;
      if (halted !== null) return over(no(halted));
      if (o.flow !== null && o.flow.join() !== page.flow.join()) return over(no('flow_changed'));
      return take(
        () => o.release(['username', 'password']),
        () => {
          if (page.answers === 'ok') return isIn();
          if (page.answers !== 'code') return over(no(page.answers));
          return {
            result: { ok: false, reason: 'needs_code' },
            code: (release) =>
              take(release, () =>
                page.typed.at(-1)?.['code'] === page.code ? isIn() : over(no('unconfirmed')),
              ),
            giveUp: () => {
              over(no('needs_owner'));
              return Promise.resolve();
            },
          };
        },
      );
    },
  };
}

export const signsIn = (site = SHOP): Turn => ({
  events: [{ tool_call: { name: 'sign_in', args: { op: 'sign_in', site } } }, { stop: 'tool_calls' }],
});
/** The bot gives something out of the vault to a service or to a command. */
export const gives = (args: JsonObject): Turn => ({
  events: [{ tool_call: { name: 'vault', args: { op: 'use', ...args } } }, { stop: 'tool_calls' }],
});
export const finds = (query = ''): Turn => ({
  events: [{ tool_call: { name: 'vault', args: { op: 'find', query } } }, { stop: 'tool_calls' }],
});
export const reads = (text = ''): Turn => ({
  events: [{ tool_call: { name: 'read_test_text', args: { op: 'read', text } } }, { stop: 'tool_calls' }],
});
/** The same, of words that somebody else wrote. */
export const readsOutside = (text: string): Turn => ({
  events: [{ tool_call: { name: 'read_test_text', args: { op: 'outside', text } } }, { stop: 'tool_calls' }],
});
/** The bot looks at a picture of a page. */
export const PICTURE = 'image/png';
export const sees = (): Turn => ({
  events: [{ tool_call: { name: 'read_test_text', args: { op: 'see' } } }, { stop: 'tool_calls' }],
});
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** From here on the item is one that was given in this talk, which only the phone sees. */
export function onlyIn({ d }: UseLab, item: string, thread: string): void {
  d.store.tx((tx) => {
    tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, thread]);
    tx.prepare('UPDATE vault_versions SET source_thread = ? WHERE item_id = ?').run([thread, item]);
  });
}

export interface UseLab {
  d: WholeDaemon;
  owner: VaultOwner;
  page: PlayedPage;
  /** Keeps a login for the site, and gives its item. */
  keep(o?: { site?: string; seed?: string; password?: string }): Promise<string>;
  /** Keeps an access key, and gives its item. */
  keepKey(o?: { value?: string; title?: string }): Promise<string>;
  /** The approval card that waits. */
  card(): ApprovalCard;
  /** The owner's yes, with the key of the item for the offer on the card. `with`: another key, or none. */
  allow(o?: { wrap?: 'none' | 'other' }): Promise<void>;
  /** What the model has read last. */
  heard(): string;
  uses(): Record<string, unknown>[];
}

/** The approval card that waits. */
export function approvalOf(d: Pick<WholeDaemon, 'rows'>): ApprovalCard {
  const [row] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  return JSON.parse((row?.['body'] ?? assert.fail('no card waits')) as string) as ApprovalCard;
}
/** The owner says yes on their phone, which sends the key of the item with it. */
export async function allows(
  { d, owner }: { d: Pick<WholeDaemon, 'rows' | 'phone' | 'mac'>; owner: VaultOwner },
  wrap?: 'none' | 'other',
): Promise<void> {
  const { phone, mac } = d;
  const card = approvalOf(d);
  const { actionId, epoch, expiresAt, policyVersion, digestInput, vault } = card;
  const offer = vault?.offer ?? assert.fail('the card has no offer');
  assert.ok(verifySignature(offer.body, offer.signature, mac.vault.signs.publicKey));
  const { pub, digest } = JSON.parse(offer.body) as VaultOffer;
  assert.equal(digest, sha256Hex(digestInput), 'the offer is for the act that is signed');
  const its = (await phone.call(
    'GET',
    `/vault/items/${vault?.item ?? ''}/envelope`,
  )) as unknown as VaultEnvelopeAnswer;
  const key = PairOfKeys.of(owner.chip.open(its.ownerWrap)).open(sealedText(its.envelope.owner));
  const to = wrap === 'other' ? new PairOfKeys().pub : pub;
  const body = canonicalJson({
    ...{ v: 1, kind: 'approval', actionId, digest, decision: 'once', expiresAt, epoch, policyVersion },
    ...{ deviceId: phone.id, nonce: phone.nonce() },
  });
  const by = phone.approve ?? assert.fail('this phone cannot approve');
  const authority = { kind: 'approval', body, keyId: by.keyId, signature: by.sign(body) };
  await phone.change('POST', `/actions/${actionId}/decision`, {
    ...{ decision: 'once', authority },
    ...(wrap === 'none' ? {} : { vaultWrap: { ...wrapOf(sealFor(to, key), to) } }),
  });
}

/**
 * The whole daemon with a vault and a login in it. The browser has no Chrome: the page of the sign-in is played. With
 * `web` it is a real Chrome, on these invented sites.
 */
export async function useLab(
  t: TestContext,
  turns: Turn[] | ((seen: Seen) => Turn | undefined),
  o: {
    isOpen?: boolean;
    background?: boolean;
    again?: UseLab;
    shows?: () => string | Promise<string>;
    web?: FixtureWeb;
    /** Invented services, where a request can go. The browser is still played. */
    internet?: FixtureWeb;
    /** Commands run in the real sandbox, which only a Mac has. */
    sandbox?: true;
    /** What came to the owner's phone. It is read behind the same questions as the real messages. */
    texts?: readonly SentCode[];
    /** Invented mail and Slack, connected in the space `personal`. */
    channel?: FixtureChannel;
    /** The Messages of the Mac, with invented texts. */
    messages?: InventedTexts;
    /** Files are read and filled in, by a plain child where there is no sandbox. */
    documents?: true;
    /** A shop that the test plays. */
    checkout?: CheckoutOptions;
    /** More models than the one of `fake`. */
    signIns?: NonNullable<Parameters<typeof wholeDaemon>[2]>['signIns'];
    /** Puts another module in the place of one that this lab leaves alone. */
    swap?: (m: DaemonModule) => DaemonModule;
  } = {},
): Promise<UseLab> {
  openSites(t);
  const page = o.again?.page ?? newPage();
  const before = o.again?.d;
  let seen = 0;
  const look = fakeTool('read_test_text', {
    read: {
      does: async ({ text }) =>
        words(typeof text === 'string' && text !== '' ? text : ((await o.shows?.()) ?? '')),
    },
    outside: {
      labels: { readsPrivate: false, returnsUntrusted: true },
      does: ({ text }) =>
        words(typeof text === 'string' ? text : '', {
          origin: 'untrusted',
          labels: { ...NONE, untrusted: true },
        }),
    },
    see: {
      async does(_, { blobs }) {
        // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
        const bytes = (async function* () {
          yield Buffer.from(`a picture of the page, ${String((seen += 1))}`);
        })();
        const about = { mediaType: PICTURE, origin: 'untrusted', labels: NONE, maxBytes: 100 } as const;
        const { sha256: blob } = await blobs.put(bytes, about);
        return { content: [{ type: 'image', blob, mediaType: PICTURE }], origin: 'untrusted', labels: NONE };
      },
    },
  });
  const d = await wholeDaemon(t, turns, {
    tools: [look],
    background: o.background ?? false,
    ...(o.signIns === undefined ? {} : { signIns: o.signIns }),
    ...(o.checkout === undefined ? {} : { checkout: o.checkout }),
    ...(o.messages === undefined
      ? {}
      : { fixtures: o.messages.fixtures, switches: { 'apple.messages': true }, rules: mayConnect }),
    ...(o.web === undefined
      ? {
          ...(o.internet === undefined ? {} : { web: o.internet }),
          swap: (m, root) =>
            m.name === 'core-shell' && o.sandbox === undefined
              ? coreShellModule({ folder: root, runner: plainRunner })
              : m.name === 'documents' && o.documents === true && ON_MAC.skip
                ? documentsModule({ folder: root, sandbox: new PlainRunner() })
                : m.name === 'vault_use'
                  ? vaultUseModule({
                      ...{ isOpen: o.isOpen ?? true, fill: played(page) },
                      ...(o.internet === undefined ? {} : { ca: o.internet.ca }),
                    })
                  : o.channel === undefined
                    ? (o.swap?.(m) ?? m)
                    : withInvented(m, o.channel),
        }
      : { web: o.web, browser: testChrome(o.web), vaultUse: true as const }),
    ...(before === undefined
      ? {}
      : { again: { root: before.root, secrets: Object.fromEntries(before.mac.secrets), mac: before.mac } }),
  });
  if (o.texts !== undefined) {
    const codes = d.host.port('textCodes');
    const reader = withTexts(d.host, o.texts);
    t.mock.method(codes, 'latestCode', reader.latestCode.bind(reader));
    t.mock.method(codes, 'codesSince', reader.codesSince.bind(reader));
  }
  const { phone, mac } = d;
  if (o.messages !== undefined) {
    o.messages.vault = mac.vault;
    o.messages.now = () => d.host.clock.now();
  }
  if (o.channel !== undefined) d.store.tx((tx) => FixtureChannel.connect(tx, 'personal', 'Home'));
  if (o.web === undefined) await withoutChrome(d);
  const owner = o.again?.owner ?? vaultOwner(phone, mac.vault);
  if (o.again === undefined) {
    await phone.sync();
    await owner.setUp();
  }
  const x: UseLab = {
    ...{ d, owner, page },
    async keep({ site = SHOP, seed, password = PASSWORD } = {}) {
      const { chip } = await phone.change('POST', '/secrets/vault', {
        item: {
          ...{ space: 'personal', kind: 'login', title: 'Shop', site },
          fields: [
            { name: 'user', value: NAME },
            { name: 'password', value: password },
            ...(seed === undefined ? [] : [{ name: 'seed', value: seed }]),
          ],
        },
      });
      return (chip as { item: string }).item;
    },
    async keepKey({ value = MADE_UP, title = 'Robot service' } = {}) {
      const { chip } = await phone.change('POST', '/secrets/vault', {
        item: { ...{ space: 'personal', kind: 'key', title }, fields: [{ name: 'key', value }] },
      });
      return (chip as { item: string }).item;
    },
    card: () => approvalOf(d),
    allow: ({ wrap } = {}) => allows(x, wrap),
    heard: () => textOf(d.script.seen.at(-1)),
    uses: () => d.rows('SELECT * FROM vault_uses ORDER BY rowid').map((r) => ({ ...r })),
  };
  return x;
}

/** The mail and the Slack that ship make room for the invented ones, which come with the voices. */
function withInvented(m: DaemonModule, channel: FixtureChannel): DaemonModule {
  if (m.name === 'voices') return withChannels(m, channel);
  return ['mail', 'slack', 'apple-messages'].includes(m.name) ? { ...mailModule(), name: m.name } : m;
}

/** The seam at which a Mac with the owner's messages hangs (`textCodes`). */
function withTexts(h: Host, sent: readonly SentCode[]): CodeReader {
  const asked = (may: (r: Reader) => boolean): readonly SentCode[] => (h.store.readTx(may) ? sent : []);
  const now = (): number => h.clock.now();
  return {
    latestCode: (q, proof) => {
      const its = asked(
        (r) =>
          signInOf(r, q, proof, { now: now(), over: false }) !== null && codeRule()?.reads(r, q) === true,
      );
      return Promise.resolve(its.find((c) => c.sender === q.sender)?.code ?? null);
    },
    codesSince: ({ space, account }, proof) =>
      Promise.resolve([
        ...asked((r) => {
          // Every place of the space is asked, a key of a model too: only the chats have texts.
          if (findRow(r, account)?.kind !== 'messages') return false;
          const signIn = signInOf(r, { space }, proof, { now: now(), over: true });
          return signIn !== null && codeRule()?.compares(r, { space, account: signIn.account }) === true;
        }),
      ]),
  };
}

/** Every place that the daemon leaves something in, what the model was told, and the log. */
export const placesOf = ({ d }: UseLab): Map<string, Buffer | string> =>
  new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ...withTables(d.root, ({ tables }) => tables),
    ['the log', d.lines.join('')],
    ['the requests to the model', d.script.seen.map((s) => JSON.stringify(s)).join('')],
    ['the mirror', JSON.stringify([d.phone.applied(), d.phone.frames(), d.phone.state()])],
  ]);

/** The browser of this daemon without a Chrome: a tab is a name, and the owner's own hand is only asked for. */
async function withoutChrome(d: WholeDaemon): Promise<void> {
  assert.equal(await d.host.need('browser'), 'ready');
  const browser = d.host.port('signInBrowser');
  const tabs: OpenTab[] = [];
  Object.defineProperty(browser.tabs, 'all', { get: () => tabs });
  Object.assign(browser, {
    take: (w: Pick<OpenTab, 'runId' | 'space' | 'as'>) => {
      const tab = { ...w, id: `tab_${tabs.length + 1}`, hold: null } as unknown as OpenTab;
      tabs.push(tab);
      return Promise.resolve(tab);
    },
    isSignedIn: () => Promise.resolve(false),
    signedIn: () => Promise.resolve(),
    drop: (tab: OpenTab) => {
      if (tabs.includes(tab)) tabs.splice(tabs.indexOf(tab), 1);
      return Promise.resolve();
    },
    bySignIn: () =>
      Promise.resolve({ cardId: 'crd_01JZ0000000000000000000009', until: d.host.clock.now() + 60_000 }),
  });
}
