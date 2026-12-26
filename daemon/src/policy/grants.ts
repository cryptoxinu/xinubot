import type { AuditSink } from '../ports.ts';
import type { GrantBody, GrantChanged, JsonObject, SignedAuthority, Subject } from '@xinu/proto';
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
import type { Grants } from './types.ts';

const DAY_MS = 24 * 60 * 60_000;
/** Length of a standing grant (07, section 11). The helper refuses one that is older than the first. */
export const HELPER_GRANT_MS = 30 * DAY_MS;
export const GRANT_MS = 90 * DAY_MS;
/** How far the clock of a device may be off. */
export const CLOCK_SKEW_MS = 60_000;
/** The operation of a grant that covers what is told to a server, and nothing it does (rule 8). */
export const DISCLOSE = 'disclose';

export interface GrantRow {
  id: string;
  body: GrantBody;
  signed: SignedAuthority;
  uses: number;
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
  binding: b.binding,
});

/** Reads a grant by what was signed. A row that says something else than its body is no grant. */
export function readGrant(row: Row): GrantRow {
  const signed: SignedAuthority = {
    ...{ kind: 'grant' as const, body: String(row['body']), keyId: String(row['key_id']) },
    signature: String(row['signature']),
  };
  const body = parseSignedBody(signed.body, ['grant']);
  for (const [column, value] of Object.entries(grantColumns(body)))
    if (row[column] !== value) throw new XinuError('bad_signature', `the grant was changed at ${column}`);
  return { id: body.grantId, body, signed, uses: Number(row['uses']) };
}

/** Throws unless this grant is good at this moment, for its own subject. */
export function checkGrant(r: Reader, g: GrantRow, now: number): void {
  const { body } = g;
  checkSigned(r, g.signed, body);
  if (body.issuedAt > now + CLOCK_SKEW_MS || body.notAfter <= now)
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
  const kind = row === undefined ? null : String(row['kind']);
  const longest = longestGrant({ tool: body.tool, operation: body.operation, kind });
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
  { subject }: Pick<GrantBody, 'subject'>,
): { label: string; now?: string } | null {
  if (subject.kind !== 'folder') return null;
  const was = r
    .prepare('SELECT label, path, space, access, revoked_at FROM folders WHERE id = ?')
    .get([subject.folderId]);
  if (was === undefined || was['revoked_at'] === null) return null;
  const now = foldersAt(r, String(was['path']), String(was['space'])).find(
    ({ access }) => access === 'write' || was['access'] === 'read',
  );
  return { label: String(was['label']), ...(now !== undefined && { now: now.id }) };
}

/**
 * The standing grants for the same thing: who may do what, where and to whom. A folder that was signed again is the same
 * place, and what named its earlier id is over.
 */
export const standingLike = (r: Reader, b: GrantBody): string[] =>
  b.scope !== 'standing'
    ? []
    : r
        .prepare(
          `SELECT id FROM grants WHERE state <> 'revoked' AND scope = 'standing' AND tool = ? AND operation = ?
             AND bot = ? AND space = ? AND (subject = ? OR json_extract(subject, '$.folderId') IN (
               SELECT was.id FROM folders was JOIN folders f ON f.path = was.path AND f.space = was.space
               WHERE f.id = ? AND was.revoked_at IS NOT NULL)) ORDER BY id`,
        )
        .all([
          ...[b.tool, b.operation, b.bot, b.space, String(grantColumns(b)['subject'])],
          b.subject.kind === 'folder' ? b.subject.folderId : null,
        ])
        .map(({ id }) => String(id));

/** `only`: the grant that authorised the action, at dispatch; null: none; undefined: any. */
export type Which = string | null | undefined;

function candidates(c: Case, tool: string, operation: string, only: Which): GrantRow[] {
  if (only === null) return [];
  const rows = c.t
    .prepare(
      `SELECT * FROM grants WHERE state = 'in_force' AND tool = ? AND operation = ? AND bot = ? AND space = ?
         AND (scope = 'standing' OR run_id = ?) AND (? IS NULL OR id = ?) ORDER BY created_at, id`,
    )
    .all([tool, operation, c.run.bot, c.run.space, c.run.id, only ?? null, only ?? null]);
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
  /** A grant fits, and its registered limit is reached. */
  limited: { grantId: string; limit: string } | null;
}

/**
 * Step 6: the grant that fits this action exactly. Of several, one that covers what the tighteners ask for. An action
 * without a subject matches nothing.
 */
export function matchGrant(c: Case, need: { tainted: boolean; disclosure: boolean }, only: Which): Match {
  const none: Match = { grant: null, limited: null };
  if (c.a.operation === DISCLOSE) return none;
  const fits = candidates(c, c.a.tool, c.a.operation, only).filter((g) =>
    c.subjects.some((s) => sameJson(s, g.body.subject)),
  );
  if (fits.length === 0) return none;
  const covers = (g: GrantRow): boolean =>
    (g.body.coversTainted || !need.tainted) && (g.body.coversDisclosure || !need.disclosure);
  const grant = fits.find(covers) ?? fits[0] ?? null;
  const limit = limitOf(c);
  if (grant === null || limit === null) return { ...none, grant };
  return { grant: null, limited: { grantId: grant.id, limit } };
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

/** Ends grants, and says so in the log and to the clients. The trust feed reads the rows after the commit. */
export class StoredGrants implements Grants {
  readonly #audit: AuditSink;
  readonly #now: () => number;
  readonly #waiting: () => { endBot(t: Tx, bot: string): void };

  constructor(o: {
    audit: AuditSink;
    now: () => number;
    /** The changes that wait. */
    waiting: () => { endBot(t: Tx, bot: string): void };
  }) {
    this.#audit = o.audit;
    this.#now = o.now;
    this.#waiting = o.waiting;
  }

  revoke(t: Tx, grantId: string, reason: string): void {
    const state = stateOf(t, grantId);
    if (state === null) throw new XinuError('not_found', 'no such grant');
    if (state !== 'revoked') this.#end(t, grantId, 'revoked', reason);
  }

  suspend(t: Tx, grantId: string, reason: string): void {
    const state = stateOf(t, grantId);
    if (state === null) throw new XinuError('not_found', 'no such grant');
    if (state === 'in_force') this.#end(t, grantId, 'suspended', reason);
  }

  suspendAccount(t: Tx, account: string): void {
    this.#suspendWhere(t, "json_extract(subject, '$.account') = ?", [account], 'account_changed');
  }

  suspendAll(t: Tx): void {
    const tasks = t.prepare("SELECT id FROM grants WHERE scope = 'task' AND state <> 'revoked' ORDER BY id");
    for (const { id } of tasks.all()) this.revoke(t, String(id), 'restore');
    this.#suspendWhere(t, '1', [], 'restore');
  }

  endBot(t: Tx, bot: string): void {
    const rows = t
      .prepare("SELECT id FROM grants WHERE bot = ? AND state <> 'revoked' ORDER BY id")
      .all([bot]);
    for (const { id } of rows) this.revoke(t, String(id), 'bot_removed');
    this.#waiting().endBot(t, bot);
  }

  /** Rule 19: a key is no longer in force. Its standing grants wait for a new signature, its task grants end. */
  signerGone(t: Tx, keyId: string): void {
    const rows = t
      .prepare("SELECT id, scope FROM grants WHERE key_id = ? AND state <> 'revoked' ORDER BY id")
      .all([keyId]);
    for (const { id, scope } of rows) {
      if (scope === 'task') this.revoke(t, String(id), 'signer_revoked');
      else this.suspend(t, String(id), 'signer_revoked');
    }
  }

  /** A task grant ends with its run. */
  endRun(t: Tx, runId: string): void {
    const rows = t
      .prepare("SELECT id FROM grants WHERE scope = 'task' AND run_id = ? AND state <> 'revoked'")
      .all([runId]);
    for (const { id } of rows) this.revoke(t, String(id), 'run_ended');
  }

  #suspendWhere(t: Tx, where: string, p: string[], reason: string): void {
    const rows = t.prepare(`SELECT id FROM grants WHERE state = 'in_force' AND ${where} ORDER BY id`).all(p);
    for (const { id } of rows) this.suspend(t, String(id), reason);
  }

  #end(t: Tx, id: string, state: 'suspended' | 'revoked', reason: string): void {
    const now = this.#now();
    t.prepare('UPDATE grants SET state = ?, state_reason = ?, revoked_at = ? WHERE id = ?').run([
      ...[state, reason, state === 'revoked' ? now : null, id],
    ]);
    this.#audit.append(t, { kind: 'revoke', body: { grantId: id, state, reason } });
    tellGrant(t, id);
  }
}

const stateOf = (r: Reader, id: string): string | null => {
  const row = r.prepare('SELECT state FROM grants WHERE id = ?').get([id]);
  return row === undefined ? null : String(row['state']);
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
