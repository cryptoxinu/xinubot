import { createHmac, randomBytes } from 'node:crypto';
import type { NoticeCodes, OwnerCodeSource, OwnerSigned } from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import { pause } from '../clock.ts';
import { allRows, changeRow, findRow, rootOf } from '../connections/rows.ts';
import { calledOf } from '../connections/words.ts';
import {
  type CodeReader,
  type CodeRule,
  FRESH_MS,
  type SignInKnown,
  type SignInProof,
} from '../connectors/shared/codes.ts';
import { putNotice } from '../engine/health.ts';
import { type Reader, epochOf, findRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import { signerOf } from '../policy/signed-items.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';

/** So long a sign-in waits for the message with the code, before its owner is asked. */
export const LOOK_MS = 45_000;
const EVERY_MS = 3000;
export const CODE_SOURCE = 'code_source';

type Signed = Pick<OwnerSigned, 'body' | 'keyId' | 'signature'>;
interface OfAccount {
  code?: Signed | null;
  codeOffered?: boolean;
}
export type CodeOffer = Pick<NoticeCodes, 'account' | 'source' | 'sender'>;

export interface CodesParts {
  clock: Clock;
  log: Logger;
  store: () => Store;
  audit: () => AuditSink;
  /** Whoever has messages in which a site can send a code. */
  readers: () => readonly CodeReader[];
}

/**
 * Where the code of a sign-in comes from when the vault has no seed for it (R-492). The owner signs one sender in one mailbox
 * or list of chats for one site, and is offered that once, after a sign-in for which they had typed the code: code has then
 * looked for that very one. No code is kept, logged or handed to anybody but the page.
 */
export class CodeSources implements CodeRule {
  readonly #p: CodesParts;
  /** Of this process. What a typed code leaves behind here says nothing without it. */
  readonly #key = randomBytes(32);

  constructor(p: CodesParts) {
    this.#p = p;
  }

  // What the connectors ask before they open a message.

  reads(r: Reader, m: { space: string; account: string; source: string; sender: string }): boolean {
    const s = sourceOf(r, m.account);
    return s !== null && s.source === m.source && s.sender === m.sender && s.space === m.space;
  }
  compares(r: Reader, { space, account }: { space: string; account: string }): boolean {
    return mayOffer(r, account)?.space === space;
  }
  signIn(r: Reader, id: string): SignInKnown | null {
    return signInAt(r, id, this.#p.clock.now());
  }

  /** The code that this sign-in waits for. Null: the owner has signed no source for the site, or no one message has come. */
  async read(o: {
    signIn: string;
    account: string;
    until: number;
    isOver: () => boolean;
  }): Promise<string | null> {
    const { clock, store, readers } = this.#p;
    const match = store().readTx((r) => {
      const [s, known] = [sourceOf(r, o.account), this.signIn(r, o.signIn)];
      if (s === null || known === null) return null;
      return {
        ...{ space: s.space, account: o.account, source: s.source },
        sender: s.sender,
        notBefore: known.began,
      };
    });
    if (match === null) return null;
    for (;;) {
      for (const reader of readers()) {
        if (o.isOver()) return null;
        const code = await this.#ask(() => reader.latestCode(match, { signIn: o.signIn }), null);
        if (code !== null) return o.isOver() ? null : code;
      }
      if (clock.now() + EVERY_MS > o.until) return null;
      await pause(clock, EVERY_MS);
    }
  }
  async #ask<T>(work: () => Promise<T>, none: T): Promise<T> {
    try {
      return await work();
    } catch (e) {
      // Its words could be of a message.
      this.#p.log.error('credentials.codes', new Error(e instanceof XinuError ? e.code : 'failed'));
      return none;
    }
  }

  /** What stays of a code that the owner typed, until the sign-in is over. */
  mark(code: string): string {
    return createHmac('sha256', this.#key).update(code.replaceAll(/[\s-]/g, '')).digest('base64');
  }

  /** After a sign-in that worked: who sent the code that the owner typed. One sender in one place is offered to them, once. */
  async find(o: { signIn: string; account: string; typed: string }): Promise<void> {
    const { store, readers } = this.#p;
    const at = store().readTx((r) => {
      const [site, known] = [mayOffer(r, o.account), this.signIn(r, o.signIn)];
      if (site === null || known === null || runOf(r, o.signIn) === null) return null;
      const there = allRows(r).filter(
        (a) => a.space === site.space && a.kind !== 'site' && a.state === 'ok' && !a.paused,
      );
      return { space: site.space, began: known.began, places: there.map((a) => a.id) };
    });
    if (at === null) return;
    const proof: SignInProof = { signIn: o.signIn };
    const sent = await Promise.all(
      at.places.flatMap((source) =>
        readers().map(async (reader) => {
          const q = { space: at.space, account: source, notBefore: at.began };
          const codes = await this.#ask(() => reader.codesSince(q, proof), []);
          return codes.filter((c) => this.mark(c.code) === o.typed).map(({ sender }) => ({ source, sender }));
        }),
      ),
    );
    const [only, ...more] = sent.flat();
    if (only === undefined || more.length > 0) return;
    store().tx((t) => {
      this.#offer(t, o, only);
    });
  }
  #offer(
    t: Tx,
    { signIn, account }: { signIn: string; account: string },
    by: { source: string; sender: string },
  ): void {
    const [site, run, from] = [mayOffer(t, account), runOf(t, signIn), findRow(t, by.source)];
    if (site === null || run === null || from === null) return;
    const sourceName = calledOf(rootOf(t, from));
    const codes = { account, site: site.label, ...by, sourceName };
    const text =
      `The code for ${insideQuotes(site.label)} came from ${insideQuotes(by.sender)}, in ${insideQuotes(sourceName)}. ` +
      'Next time it can be read there for you. Only messages of this sender are looked at, only while a sign-in to ' +
      'this site waits for a code, and only the code is taken.';
    const card = putNotice(t, {
      ...{ code: CODE_SOURCE, text, actions: ['read_codes', 'ack'], codes },
      ...{ threadId: run.threadId, runId: run.id },
      labels: { spaces: [site.space], private: false, untrusted: false, privateSources: [] },
    });
    if (card !== null) changeRow(t, this.#p.clock, account, { config: { codeOffered: true, code: null } });
  }

  // What the owner says.

  /** They signed it, on the card that offered exactly this. */
  accept(t: Tx, account: string, body: OwnerCodeSource, signed: OwnerSigned, device: string): void {
    const cards = openOffers(t, account);
    const card = cards.find(({ codes }) => codes.source === body.source && codes.sender === body.sender);
    if (body.account !== account || card === undefined)
      throw new XinuError('conflict', 'this is not offered any more: sign in once more');
    const [site, from] = [findRow(t, account), findRow(t, body.source)];
    if (site === null || site.state === 'removing' || from?.space !== site.space)
      throw new XinuError('not_found', 'one of the two connections is gone');
    const { keyId, signature } = signed;
    this.#change(t, account, { body: signed.body, keyId, signature }, body.source);
    this.#p.audit().append(t, {
      kind: 'sign_in',
      body: { act: CODE_SOURCE, account, source: body.source, sender: body.sender, deviceId: device },
    });
    t.updateCard(card.id, { state: 'resolved', resolvedBy: device });
  }
  /** "Stop". It needs no signature, and nothing offers it again by itself. */
  stop(t: Tx, account: string, device: string): void {
    const code = configOf(t, account)?.code ?? null;
    if (code === null) return;
    this.#change(t, account, null, bodyOf(code)?.source);
    this.#p.audit().append(t, {
      kind: 'sign_in',
      body: { act: CODE_SOURCE, account, deviceId: device, stopped: true },
    });
  }
  /** Both rows show it. */
  #change(
    t: Tx,
    account: string,
    code: (Signed & Record<string, string>) | null,
    source: string | undefined,
  ): void {
    changeRow(t, this.#p.clock, account, { config: { code } });
    if (source !== undefined && findRow(t, source) !== null) changeRow(t, this.#p.clock, source, {});
  }
}

function configOf(r: Reader, account: string): (OfAccount & { space: string; label: string }) | null {
  const row = r
    .prepare(
      "SELECT space, label, config FROM accounts WHERE id = ? AND kind = 'site' AND state <> 'removing'",
    )
    .get([account]);
  if (row === undefined) return null;
  const { code, codeOffered } = JSON.parse(String(row['config'])) as OfAccount;
  return {
    ...{ space: String(row['space']), label: String(row['label']) },
    code: code ?? null,
    codeOffered: codeOffered === true,
  };
}
function bodyOf(kept: Signed): OwnerCodeSource | null {
  try {
    return parseSignedBody(kept.body, [CODE_SOURCE]);
  } catch {
    return null;
  }
}
/** What the owner has signed for this site, while the signature counts: a key that was taken back and a restore end it. */
export function sourceOf(
  r: Reader,
  account: string,
): { space: string; label: string; source: string; sender: string } | null {
  const kept = configOf(r, account);
  const code = kept?.code ?? null;
  if (kept === null || code === null) return null;
  const body = bodyOf(code);
  if (body?.account !== account || body.epoch !== epochOf(r)) return null;
  if (signerOf(r, code, CODE_SOURCE)?.counts !== true) return null;
  return { space: kept.space, label: kept.label, source: body.source, sender: body.sender };
}
/** The sites whose codes are read in one of these places. */
export const codesFor = (
  r: Reader,
  places: ReadonlySet<string>,
): { account: string; site: string; sender: string }[] =>
  r
    .prepare(
      "SELECT id FROM accounts WHERE kind = 'site' AND json_extract(config, '$.code') IS NOT NULL ORDER BY id",
    )
    .all([])
    .flatMap(({ id }) => {
      const s = sourceOf(r, String(id));
      return s !== null && places.has(s.source)
        ? [{ account: String(id), site: s.label, sender: s.sender }]
        : [];
    });

/** Once for each site. One that the owner had signed and that counts no more may be offered again. */
function mayOffer(r: Reader, account: string): { space: string; label: string } | null {
  const kept = configOf(r, account);
  if (kept === null || sourceOf(r, account) !== null) return null;
  return kept.codeOffered === true && kept.code === null ? null : kept;
}

const openOffers = (r: Reader, account: string): { id: string; codes: CodeOffer }[] =>
  r
    .prepare(
      `SELECT id, json_extract(body, '$.codes') AS codes FROM cards
       WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?
         AND json_extract(body, '$.codes.account') = ? ORDER BY rowid DESC`,
    )
    .all([CODE_SOURCE, account])
    .map((c) => ({ id: String(c['id']), codes: JSON.parse(String(c['codes'])) as CodeOffer }));

/** The run of a sign-in by hand, when it is the owner's own: nobody else's work brings an offer. */
function runOf(r: Reader, signIn: string): { id: string; threadId: string } | null {
  const id = r.prepare('SELECT run_id FROM sign_ins WHERE id = ?').get([signIn])?.['run_id'];
  const run = typeof id === 'string' ? findRun(r, id) : null;
  return run?.origin === 'owner' ? { id: run.id, threadId: run.threadId } : null;
}

/**
 * A sign-in with a login of the owner's, by hand or from the vault, as its own row says: one that waits for its code now, or
 * one that has just worked.
 */
function signInAt(r: Reader, id: string, now: number): SignInKnown | null {
  const row = r
    .prepare(
      `SELECT a.space, s.account_id, s.created_at, s.ended_at FROM sign_ins s JOIN accounts a ON a.id = s.account_id
       WHERE s.id = ?1 AND ((s.phase IN ('sent', 'code') AND s.ends_at > ?2) OR s.outcome = 'ok')
       UNION ALL
       SELECT a.space, u.account_id, u.created_at, u.ended_at FROM vault_uses u JOIN accounts a ON a.id = u.account_id
       WHERE u.id = ?1 AND ((u.phase = 'sent' AND u.created_at > ?2 - ?3) OR u.outcome = 'ok')`,
    )
    .get([id, now, FRESH_MS]);
  if (row === undefined) return null;
  const ended = row['ended_at'];
  return {
    ...{ space: String(row['space']), account: String(row['account_id']), began: Number(row['created_at']) },
    ended: ended === null ? null : Number(ended),
  };
}
