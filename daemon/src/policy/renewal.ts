import type { GrantBody, GrantRenewal, SignedAuthority } from '@xinu/proto';
import { noticeThread } from '../engine/health.ts';
import { type Reader, epochOf } from '../engine/rows.ts';
import type { idMaker } from '../ids.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Row, Tx } from '../store/index.ts';
import type { Bots } from './bots.ts';
import { findAccount, sameJson } from './case.ts';
import { type GrantRow, accountOf, bindingOf, longestGrant, readGrant, toolDigestOf } from './grants.ts';
import { checkMinted, mint, putGrant } from './minting.ts';
import type { Grants } from './types.ts';

/** How long before its end a grant is offered again (07, section 11). */
const LEAD_MS = 7 * 24 * 60 * 60_000;
/** Grants on one sheet, and signatures in one request. The rest comes when this sheet has its answer. */
const MAX_GRANTS = 50;
const NO_LABELS = { spaces: [], private: false, untrusted: false, privateSources: [] };

export interface RenewalParts {
  clock: Clock;
  audit: AuditSink;
  grants: Grants;
  bots: Bots;
  newId: ReturnType<typeof idMaker>;
}

interface OpenCard {
  id: string;
  grants: GrantRenewal[];
}
const cardOf = (row: Row): OpenCard => ({
  id: String(row['id']),
  grants: (JSON.parse(String(row['body'])) as { grants: GrantRenewal[] }).grants,
});

/** Rule 16: one card offers every standing grant that ends soon or waits for a new signature. */
export class Renewal {
  readonly #o: RenewalParts;

  constructor(o: RenewalParts) {
    this.#o = o;
  }

  /** Brings the card in line with the grants of now. Called by the daily job and after a grant has changed. */
  refresh(t: Tx): void {
    const open = openCard(t);
    const isShown = (g: GrantRow): boolean => open?.grants.some((x) => x.replaces === g.id) ?? false;
    const due = this.#due(t).filter(({ body }) => this.#o.bots.canHold(t, body.bot, body.space));
    const grants = [...due.filter(isShown), ...due.filter((g) => !isShown(g))]
      .flatMap((g) => this.#offer(t, g, open) ?? [])
      .slice(0, MAX_GRANTS);
    if (grants.length === 0) {
      if (open !== null) t.updateCard(open.id, { state: 'superseded' });
      return;
    }
    const body = { grants, dueAt: this.#dueAt(t, grants) };
    if (open !== null) {
      if (!sameJson(open.grants, grants)) t.updateCard(open.id, { body });
      return;
    }
    const threadId = noticeThread(t);
    if (threadId === null) return;
    t.putCard({ kind: 'grant_renewal', threadId, createdBy: 'engine', labels: NO_LABELS, body });
  }

  /** One signed body of the card. False when this grant is not on it. */
  confirm(t: Tx, grantId: string, signed: SignedAuthority, deviceId: string): boolean {
    const open = openCard(t);
    const offer = open?.grants.find((g) => g.body.grantId === grantId);
    if (open === null || offer === undefined) return false;
    this.#o.bots.require(t, offer.body.bot, offer.body.space);
    const now = this.#o.clock.now();
    const body = checkMinted(t, signed, {
      minted: { ...offer.body, coversTainted: false, coversDisclosure: false },
      // A switch that the old grant had on is on the card; no other.
      switches: { tainted: offer.body.coversTainted, disclosure: offer.body.coversDisclosure },
      ...{ deviceId, now },
    });
    putGrant(t, this.#o.audit, signed, body, now);
    this.#o.grants.revoke(t, offer.replaces, 'renewed');
    const left = open.grants.filter((g) => g !== offer);
    if (left.length === 0) t.updateCard(open.id, { state: 'resolved', resolvedBy: deviceId });
    else t.updateCard(open.id, { body: { grants: left, dueAt: this.#dueAt(t, left) } });
    return true;
  }

  #due(r: Reader): GrantRow[] {
    // What the owner put away on an earlier card is not offered again: it ends, and its action asks.
    const dismissed = new Set(
      r
        .prepare(
          `SELECT body FROM cards WHERE kind = 'grant_renewal' AND state = 'resolved' AND resolved_by IS NOT NULL`,
        )
        .all()
        .flatMap((c) => cardOf({ ...c, id: '' }).grants.map((g) => g.replaces)),
    );
    return r
      .prepare(
        `SELECT * FROM grants WHERE scope = 'standing'
           AND (state = 'suspended' OR (state = 'in_force' AND not_after <= ?)) ORDER BY not_after, id`,
      )
      .all([this.#o.clock.now() + LEAD_MS])
      .filter((row) => !dismissed.has(String(row['id'])))
      .flatMap((row) => {
        try {
          return [readGrant(row)];
        } catch {
          return []; // a row that says something else than was signed is not signed again
        }
      });
  }

  /** The new body for a grant; the one on the open card, while it still holds. */
  #offer(t: Tx, g: GrantRow, open: OpenCard | null): GrantRenewal | null {
    const { body: old } = g;
    const account = accountOf(old.subject);
    const found = account === null ? null : findAccount(t, account);
    if (account !== null && found === null) return null;
    // Of a tool that is another one now it is not offered again: whoever wants it says so at the next question.
    const toolDigest = toolDigestOf(t, old);
    if (toolDigest !== old.toolDigest) return null;
    const now = this.#o.clock.now();
    const binding = bindingOf(t, old.subject);
    const there = open?.grants.find((x) => x.replaces === g.id);
    if (
      there !== undefined &&
      there.body.binding === binding &&
      there.body.toolDigest === toolDigest &&
      there.body.epoch === epochOf(t) &&
      there.body.notAfter > now + LEAD_MS
    )
      return there;
    const { tool, operation, subject, bot, space, codeSource, maxUses } = old;
    const minted: GrantBody = mint({
      ...{ grantId: this.#o.newId('grt'), tool, operation, subject, bot, space, binding, epoch: epochOf(t) },
      notAfter: now + longestGrant({ tool, operation, kind: found?.kind ?? null }),
      ...(codeSource === undefined ? {} : { codeSource }),
      toolDigest,
    });
    return {
      replaces: g.id,
      body: {
        ...minted,
        ...{ coversTainted: old.coversTainted, coversDisclosure: old.coversDisclosure },
        ...(maxUses === undefined ? {} : { maxUses }),
      },
    };
  }

  /** When the first of them ends; now for one that does not count any more. */
  #dueAt(r: Reader, grants: readonly GrantRenewal[]): number {
    const ends = grants.map(({ replaces }) => {
      const row = r.prepare('SELECT state, not_after FROM grants WHERE id = ?').get([replaces]);
      return row?.['state'] === 'in_force' ? Number(row['not_after']) : this.#o.clock.now();
    });
    return Math.min(...ends);
  }
}

function openCard(r: Reader): OpenCard | null {
  const row = r
    .prepare("SELECT id, body FROM cards WHERE kind = 'grant_renewal' AND state = 'open' ORDER BY id LIMIT 1")
    .get();
  return row === undefined ? null : cardOf(row);
}
