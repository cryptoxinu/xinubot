import type { AuditSink } from '../ports.ts';
import type { Condition, GrantBody, GrantChanged, JsonObject, SignedAuthority, Subject } from '@xinu/proto';
import { canonicalJson, parseSignedBody } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Row, Tx } from '../store/index.ts';
import { type Case, sameJson } from './case.ts';
import { foldersAt } from './host-view.ts';
import { checkSigned } from './keys.ts';
import { type Where, grantLimits, isHelperGated, serverToolsRule } from './registries.ts';
import { mcpServer } from './settings.ts';
import { answers, overADay, subjectFits, termsFor } from './mandates/match.ts';
import type { Grants } from './types.ts';

const DAY_MS = 24 * 60 * 60_000;
/** Length of a grant for a task (07, section 11). The helper refuses any that is older than the first. */
export const HELPER_GRANT_MS = 30 * DAY_MS;
export const GRANT_MS = 90 * DAY_MS;
/** A term ends with its mandate, and no mandate lasts longer than this (07, section 13.3). */
export const TERM_MS = 365 * DAY_MS;
/** How far the clock of a device may be off. */
export const CLOCK_SKEW_MS = 60_000;
/** The operation of a grant that covers what is told to a server, and nothing it does (rule 8). */
export const DISCLOSE = 'disclose';

export interface GrantRow {
  id: string;
  body: GrantBody;
  signed: SignedAuthority;
  uses: number;
  /** What holds now: as signed, or less. */
  notAfter: number;
  perDay?: number;
  sameText?: number;
  /** Of a term: under which its uses are counted, also when it is signed again. */
  line: string;
}

/** What the body of a grant says, in the columns by which it is found. */
export const grantColumns = (b: GrantBody): Record<string, string | number | null> => ({
  ...{
    id: b.grantId,
    tool: b.tool,
    operation: b.operation,
    subject: canonicalJson(b.subject as unknown as JsonObject),
  },
  ...{ bot: b.bot, space: b.space, covers_tainted: Number(b.coversTainted) },
  ...{ covers_disclosure: Number(b.coversDisclosure), scope: b.scope, run_id: b.runId ?? null },
  ...{ max_uses: b.maxUses ?? null, issued_at: b.issuedAt, not_after: b.notAfter, device_id: b.deviceId },
  ...{ binding: b.binding, mandate_id: b.mandateId ?? null, covers: canonicalJson(b.covers ?? []) },
  ...{ per_day: b.perDay ?? null, same_text: b.sameText ?? null },
  errand: b.errand === undefined ? null : canonicalJson(b.errand as unknown as JsonObject),
});
/** The numbers of a term that the owner can lower without a signature (R-157). */
const LOWERED: ReadonlySet<string> = new Set(['not_after', 'per_day', 'same_text']);
const isLower = (now: unknown, signed: string | number | null): boolean =>
  typeof now === 'number' && typeof signed === 'number' && now < signed;

/** Reads a grant by what was signed. A row that says something else than its body is no grant. */
export function readGrant(row: Row): GrantRow {
  const signed: SignedAuthority = {
    ...{ kind: 'grant' as const, body: String(row['body']), keyId: String(row['key_id']) },
    signature: String(row['signature']),
  };
  const body = parseSignedBody(signed.body, ['grant']);
  for (const [column, value] of Object.entries(grantColumns(body)))
    if (row[column] !== value && !(LOWERED.has(column) && isLower(row[column], value)))
      throw new XinuError('bad_signature', `the grant was changed at ${column}`);
  const [perDay, sameText, line] = [row['per_day'], row['same_text'], row['line']];
  return {
    ...{ id: body.grantId, body, signed, uses: Number(row['uses']), notAfter: Number(row['not_after']) },
    ...(typeof perDay === 'number' ? { perDay } : {}),
    ...(typeof sameText === 'number' ? { sameText } : {}),
    line: typeof line === 'string' ? line : body.grantId,
  };
}

/** Throws unless this grant is good at this moment, for its own subject. */
export function checkGrant(r: Reader, g: GrantRow, now: number): void {
  const { body } = g;
  checkSigned(r, g.signed, body);
  if (body.issuedAt > now + CLOCK_SKEW_MS || g.notAfter <= now)
    throw new XinuError('approval_expired', 'the grant is out of its time');
  if (body.maxUses !== undefined && g.uses >= body.maxUses)
    throw new XinuError('approval_expired', 'the grant is used up');
  const account = accountOf(body.subject);
  const row =
    account === null
      ? undefined
      : r.prepare('SELECT kind, binding FROM accounts WHERE id = ?').get([account]);
  if (account !== null && row?.['binding'] !== body.binding)
    throw new XinuError('superseded', 'the account is another one since');
  if (account === null && body.binding !== 0)
    throw new XinuError('superseded', 'the grant names an account that its subject does not');
  checkTool(r, body);
  const where = {
    tool: body.tool,
    operation: body.operation,
    kind: row === undefined ? null : String(row['kind']),
  };
  const longest = body.mandateId === undefined ? longestGrant(where) : longestTerm(where);
  if (now - body.issuedAt > longest) throw new XinuError('approval_expired', 'the grant is too old');
}
/**
 * What a permission says of the tool that it is for: "Always" was said of what the tool of a server was then (R-539).
 * Undefined for our own tools, and for one about telling a server something. Null: nobody can sign for this tool now.
 */
export function toolDigestOf(r: Reader, w: Pick<GrantBody, 'tool' | 'operation'>): string | null | undefined {
  const rule = serverToolsRule();
  if (rule === null || w.operation === DISCLOSE || !w.tool.startsWith('mcp:')) return undefined;
  return rule.digestOf(r, w.tool);
}
export function checkTool(r: Reader, body: Pick<GrantBody, 'tool' | 'operation' | 'toolDigest'>): void {
  if (toolDigestOf(r, body) !== body.toolDigest)
    throw new XinuError('superseded', 'the tool is another one than the one that this was signed for');
}
export const longestGrant = (w: Where): number => (isHelperGated(w) ? HELPER_GRANT_MS : GRANT_MS);
export const longestTerm = (w: Where): number => (isHelperGated(w) ? HELPER_GRANT_MS : TERM_MS);

export const accountOf = (s: Subject): string | null => ('account' in s ? s.account : null);
/** `accounts.binding` for a subject: 0 without an account. */
export function bindingOf(r: Reader, s: Subject): number {
  const account = accountOf(s);
  if (account === null) return 0;
  const row = r.prepare('SELECT binding FROM accounts WHERE id = ?').get([account]);
  if (row === undefined) throw new XinuError('not_found', 'no such account');
  return Number(row['binding']);
}

/** Of a permission for a folder that is closed now: its name, and the one that the owner signed in its place since. */
export function closedFolderOf(
  r: Reader,
  { subject }: Partial<GrantBody>,
): { label: string; now?: string } | null {
  if (subject?.kind !== 'folder') return null;
  const was = r
    .prepare('SELECT label, path, space, access, revoked_at FROM folders WHERE id = ?')
    .get([subject.folderId]);
  if (was === undefined || was['revoked_at'] === null) return null;
  const now = foldersAt(r, String(was['path']), String(was['space'])).find(
    ({ access }) => access === 'write' || was['access'] === 'read',
  );
  return { label: String(was['label']), ...(now !== undefined && { now: now.id }) };
}

/** `only`: the grant that authorised the action, at dispatch; null: none; undefined: any. */
export type Which = string | null | undefined;

/**
 * What may answer for this run: the terms of its mandate, or of the everyday one, and for work without a mandate what the
 * owner allowed for the run. Nothing is combined with another sheet (R-153, point 5).
 */
function candidates(c: Case, tool: string, operation: string, only: Which): GrantRow[] {
  if (only === null) return [];
  const all = [...termsFor(c, tool, operation), ...taskGrants(c, tool, operation)];
  return only === undefined ? all : all.filter((g) => g.id === only);
}
function taskGrants(c: Case, tool: string, operation: string): GrantRow[] {
  if (c.run.mandate !== undefined) return [];
  const rows = c.t
    .prepare(
      `SELECT * FROM grants WHERE state = 'in_force' AND scope = 'task' AND run_id = ? AND tool = ? AND operation = ?
         AND bot = ? AND space = ? ORDER BY created_at, id`,
    )
    .all([c.run.id, tool, operation, c.run.bot, c.run.space]);
  return rows.flatMap((row) => {
    try {
      const g = readGrant(row);
      checkGrant(c.t, g, c.now);
      return [g];
    } catch {
      return []; // one that does not check is as if it were not there
    }
  });
}

export interface Match {
  grant: GrantRow | null;
  /** A grant fits, and a limit of it is reached. */
  limited: { grant: GrantRow; limit: string } | null;
}

export interface Need {
  tainted: boolean;
  disclosure: boolean;
  /** Every reason of step 4 that a term may answer. */
  conditions: readonly Condition[];
}

/**
 * Step 6: the grant that fits this action, and answers every reason of step 4. Of several, one that covers what the
 * tighteners ask for and that is not used up for today. An action without a subject matches nothing.
 */
export function matchGrant(c: Case, need: Need, only: Which): Match {
  const none: Match = { grant: null, limited: null };
  if (c.a.operation === DISCLOSE) return none;
  const fits = candidates(c, c.a.tool, c.a.operation, only).filter(
    (g) => subjectFits(c, g.id, g.body.subject) && answers(c, g, need.conditions),
  );
  if (fits.length === 0) return none;
  const covers = (g: GrantRow): boolean =>
    (g.body.coversTainted || !need.tainted) && (g.body.coversDisclosure || !need.disclosure);
  const ranked = [...fits.filter(covers), ...fits.filter((g) => !covers(g))];
  const grant = ranked.find((g) => overADay(c, g) === null) ?? ranked[0];
  const limit = grant === undefined ? null : (limitOf(c) ?? overADay(c, grant));
  if (grant === undefined || limit === null) return { ...none, grant: grant ?? null };
  return { grant: null, limited: { grant, limit } };
}

/** The registered limit that this action would pass, by name. One that cannot say counts as reached. */
export function limitOf(c: Case): string | null {
  for (const fn of grantLimits(c.where)) {
    try {
      const reached = fn(c.t, c.a, c.now);
      if (reached !== null) return reached.limit;
    } catch {
      return 'unknown';
    }
  }
  return null;
}

/**
 * The server of a read that asks only because its arguments could tell that server something. Its grant is about telling
 * that server, for all its tools (L28a, rule 22). A tool that also does something keeps a grant of its own.
 */
export const toldServer = (a: Pick<Action, 'tool' | 'facts' | 'decision'>): string | null =>
  a.facts.effect === 'read' && a.decision.rules.some((r) => r.ruleId === 'tight.disclosure')
    ? mcpServer(a.tool)
    : null;

/** Whether the owner has allowed telling things to this server. It allows nothing that the server does. */
export function coversDisclosureTo(c: Case): boolean {
  const server = mcpServer(c.a.tool);
  if (server === null || c.account === null) return false;
  const subject: Subject = { kind: 'account', account: c.account.id };
  return candidates(c, server, DISCLOSE, undefined).some((g) => sameJson(g.body.subject, subject));
}

/** What the mandates do when something ends that a term, or a whole sheet, stands on. */
export interface OfMandates {
  /** A term of it was taken away or put back on hold: its revision rises (R-156). */
  touched(t: Tx, mandateId: string, reason: string): void;
  suspendAll(t: Tx): void;
  signerGone(t: Tx, keyId: string): void;
  endBot(t: Tx, bot: string): void;
  /** A tool of a server is another one now: a sheet that would allow what it was can no longer be signed (R-539). */
  endTool(t: Tx, tool: string): void;
}

/** Ends grants, and says so in the log and to the clients. The trust feed reads the rows after the commit. */
export class StoredGrants implements Grants {
  readonly #audit: AuditSink;
  readonly #now: () => number;
  readonly #waiting: () => { endBot(t: Tx, bot: string): void };
  readonly #mandates: () => OfMandates;

  constructor(o: {
    audit: AuditSink;
    now: () => number;
    /** The changes that wait. */
    waiting: () => { endBot(t: Tx, bot: string): void };
    mandates: () => OfMandates;
  }) {
    this.#audit = o.audit;
    this.#now = o.now;
    this.#waiting = o.waiting;
    this.#mandates = o.mandates;
  }

  revoke(t: Tx, grantId: string, reason: string): void {
    if (stateOf(t, grantId) !== 'revoked') this.#endAll(t, [grantId], 'revoked', reason);
  }

  suspend(t: Tx, grantId: string, reason: string): void {
    if (stateOf(t, grantId) === 'in_force') this.#endAll(t, [grantId], 'suspended', reason);
  }

  suspendAccount(t: Tx, account: string): void {
    this.#suspendWhere(t, "json_extract(subject, '$.account') = ?", [account], 'account_changed');
  }

  suspendAll(t: Tx): void {
    this.#mandates().suspendAll(t);
    const tasks = t.prepare("SELECT id FROM grants WHERE scope = 'task' AND state <> 'revoked' ORDER BY id");
    for (const { id } of tasks.all()) this.revoke(t, String(id), 'restore');
    this.#suspendWhere(t, '1', [], 'restore');
  }

  endBot(t: Tx, bot: string): void {
    this.#mandates().endBot(t, bot);
    const rows = t
      .prepare("SELECT id FROM grants WHERE bot = ? AND state <> 'revoked' ORDER BY id")
      .all([bot]);
    this.#endAll(t, rows.map(idOf), 'revoked', 'bot_removed');
    this.#waiting().endBot(t, bot);
  }

  endTool(t: Tx, tool: string, reason: string): void {
    const rows = t
      .prepare("SELECT id FROM grants WHERE tool = ? AND state <> 'revoked' ORDER BY id")
      .all([tool]);
    // First what waits: the end of a term draws the sheets again, with what the tool is now.
    this.#mandates().endTool(t, tool);
    this.#endAll(t, rows.map(idOf), 'revoked', reason);
  }

  /** Rule 19: a key is no longer in force. Its standing grants wait for a new signature, its task grants end. */
  signerGone(t: Tx, keyId: string): void {
    this.#mandates().signerGone(t, keyId);
    const all = (where: string): string[] =>
      t.prepare(`SELECT id FROM grants WHERE key_id = ? AND ${where} ORDER BY id`).all([keyId]).map(idOf);
    this.#endAll(t, all("scope = 'task' AND state <> 'revoked'"), 'revoked', 'signer_revoked');
    this.#endAll(t, all("scope <> 'task' AND state = 'in_force'"), 'suspended', 'signer_revoked');
  }

  /** A task grant ends with its run. */
  endRun(t: Tx, runId: string): void {
    const rows = t
      .prepare("SELECT id FROM grants WHERE scope = 'task' AND run_id = ? AND state <> 'revoked'")
      .all([runId]);
    this.#endAll(t, rows.map(idOf), 'revoked', 'run_ended');
  }

  #suspendWhere(t: Tx, where: string, p: string[], reason: string): void {
    const rows = t.prepare(`SELECT id FROM grants WHERE state = 'in_force' AND ${where} ORDER BY id`).all(p);
    this.#endAll(t, rows.map(idOf), 'suspended', reason);
  }

  /** By whatever route a term ends, the revision of its mandate rises once with it. */
  #endAll(t: Tx, ids: readonly string[], state: 'suspended' | 'revoked', reason: string): void {
    const of = new Set<string>();
    for (const id of ids) {
      this.end(t, id, state, reason);
      const mandate = t.prepare('SELECT mandate_id FROM grants WHERE id = ?').get([id])?.['mandate_id'];
      if (typeof mandate === 'string') of.add(mandate);
    }
    for (const id of of) this.#mandates().touched(t, id, reason);
  }

  /** One grant alone. For what changes its mandate too, in the same transaction (`mandates/`). */
  end(t: Tx, id: string, state: 'suspended' | 'revoked', reason: string): void {
    const now = this.#now();
    t.prepare('UPDATE grants SET state = ?, state_reason = ?, revoked_at = ? WHERE id = ?').run([
      ...[state, reason, state === 'revoked' ? now : null, id],
    ]);
    this.#audit.append(t, { kind: 'revoke', body: { grantId: id, state, reason } });
    tellGrant(t, id);
  }
}

const idOf = (row: Row): string => String(row['id']);
/** The one that has taken the place of this grant by a new signature. A device that ends the old one may not know of it yet. */
export function renewedSince(r: Reader, id: string): string {
  const row = r
    .prepare(
      `SELECT g.id FROM grants old JOIN grants g ON g.line = ifnull(old.line, old.id) AND g.state <> 'revoked'
       WHERE old.id = ? AND old.state = 'revoked' AND old.state_reason = 'renewed'`,
    )
    .get([id]);
  return row === undefined ? id : idOf(row);
}
const stateOf = (r: Reader, id: string): string => {
  const row = r.prepare('SELECT state FROM grants WHERE id = ?').get([id]);
  if (row === undefined) throw new XinuError('not_found', 'no such grant');
  return String(row['state']);
};

/** `grant.changed`, from the row. */
export function tellGrant(t: Tx, id: string): void {
  const row = t.prepare('SELECT state, uses, not_after FROM grants WHERE id = ?').get([id]);
  if (row === undefined) return;
  const { state, uses, not_after: notAfter } = row;
  const payload: GrantChanged = {
    ...{ grantId: id, state: state as GrantChanged['state'], uses: Number(uses), notAfter: Number(notAfter) },
  };
  t.append({ type: 'grant.changed', payload });
}
