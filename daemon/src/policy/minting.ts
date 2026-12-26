import type { GrantBody, SignedAuthority, Subject } from '@xinu/proto';
import { canonicalJson, parseSignedBody } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { AuditSink } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { sameJson } from './case.ts';
import { CLOCK_SKEW_MS, DISCLOSE, bindingOf, checkTool, grantColumns, tellGrant } from './grants.ts';
import { checkSigned } from './keys.ts';

const MIN_NONCE = 16;

/** The grant that a surface shows, as the daemon mints it. The device adds itself, a nonce and the time (rule 15). */
export function mint(o: {
  grantId: string;
  tool: string;
  operation: string;
  subject: Subject;
  binding: number;
  bot: string;
  space: string;
  runId?: string;
  epoch: number;
  notAfter: number;
  codeSource?: string;
  /** From `toolDigestOf`. Without one the grant of such a tool counts for nothing. */
  toolDigest?: string | null | undefined;
  /** Of a term, with what only a term has. */
  term?: Pick<GrantBody, 'mandateId' | 'covers' | 'perDay' | 'sameText' | 'errand' | 'maxUses'>;
}): GrantBody {
  const { runId, codeSource, toolDigest, term = {}, ...rest } = o;
  return {
    ...{ v: 1, kind: 'grant', ...rest, coversTainted: false, coversDisclosure: false },
    ...(runId === undefined ? { scope: 'standing' } : { scope: 'task', runId }),
    ...(codeSource === undefined ? {} : { codeSource }),
    ...(toolDigest === undefined || toolDigest === null ? {} : { toolDigest }),
    ...term,
    ...{ issuedAt: 0, deviceId: '', nonce: '' },
  };
}

const mismatch = (what: string): never => {
  throw new XinuError('approval_mismatch', `the signed grant differs from the one shown: ${what}`);
};

/**
 * Checks a signed grant against the one that was minted for it: equal, or narrower by an earlier end, a lower number or a
 * switch left off. `switches`: those that the surface showed.
 */
export function checkMinted(
  r: Reader,
  signed: SignedAuthority,
  o: {
    minted: GrantBody;
    switches: { tainted: boolean; disclosure: boolean };
    deviceId: string;
    now: number;
  },
): GrantBody {
  const { minted, switches, now } = o;
  let body: GrantBody;
  try {
    body = parseSignedBody(signed.body, ['grant']);
  } catch {
    return mismatch('its form');
  }
  if (signed.kind !== 'grant') mismatch('its kind');
  checkSigned(r, signed, body);
  if (body.deviceId !== o.deviceId) mismatch('the device');
  // Everything else is as minted, so a field that nobody thought of here cannot slip through.
  const asMinted: GrantBody = {
    ...body,
    ...{ deviceId: minted.deviceId, nonce: minted.nonce, issuedAt: minted.issuedAt },
    ...{ notAfter: minted.notAfter, coversTainted: false, coversDisclosure: false },
  };
  for (const k of ['maxUses', 'perDay', 'sameText'] as const) {
    if (minted[k] === undefined) delete asMinted[k];
    else asMinted[k] = minted[k];
  }
  if (!sameJson(asMinted, minted)) mismatch('its content');
  if (body.coversTainted && !switches.tainted) mismatch('a switch that was not shown');
  if (body.coversDisclosure && !switches.disclosure) mismatch('a switch that was not shown');
  if (body.notAfter > minted.notAfter || body.notAfter <= now) mismatch('its end');
  if (body.maxUses !== undefined && (body.maxUses < 1 || body.maxUses > (minted.maxUses ?? Infinity)))
    mismatch('the number of uses');
  if (minted.maxUses !== undefined && body.maxUses === undefined) mismatch('the number of uses');
  for (const k of ['perDay', 'sameText'] as const)
    if (minted[k] !== undefined && !(body[k] !== undefined && body[k] >= 1 && body[k] <= minted[k]))
      mismatch('a count of the term');
  // Nobody counts what a server is told, so a number would promise what does not hold.
  if (body.operation === DISCLOSE && (body.maxUses ?? body.perDay) !== undefined)
    mismatch('a number for what a server may be told');
  if (Math.abs(body.issuedAt - now) > CLOCK_SKEW_MS) mismatch('the time of signing');
  if (body.nonce.length < MIN_NONCE) mismatch('its nonce');
  if (bindingOf(r, body.subject) !== body.binding)
    throw new XinuError('superseded', 'the account is another one since');
  checkTool(r, body);
  assertNewNonce(r, 'grants', signed.keyId, body.nonce);
  return body;
}

export function assertNewNonce(r: Reader, table: 'grants' | 'approvals', keyId: string, nonce: string): void {
  const used = r
    .prepare(
      table === 'grants'
        ? `SELECT 1 AS n FROM grants WHERE key_id = ? AND json_valid(body) AND json_extract(body, '$.nonce') = ?`
        : `SELECT 1 AS n FROM approvals WHERE key_id = ? AND body IS NOT NULL AND json_extract(body, '$.nonce') = ?`,
    )
    .get([keyId, nonce]);
  if (nonce.length < MIN_NONCE) throw new XinuError('approval_mismatch', 'the signature has no nonce');
  if (used !== undefined) throw new XinuError('conflict', 'this signature was used before');
}

/** Puts a checked grant in force, with its audit row and its event. */
export function putGrant(
  t: Tx,
  audit: AuditSink,
  signed: SignedAuthority,
  body: GrantBody,
  now: number,
  /** Of a term that is signed again: what it was used until now, and under which its uses are counted. */
  before: { uses: number; line: string } | null = null,
): void {
  const row = {
    ...{ ...grantColumns(body), line: before?.line ?? null },
    ...{
      state: 'in_force',
      uses: before?.uses ?? 0,
      body: signed.body,
      key_id: signed.keyId,
      signature: signed.signature,
    },
    created_at: now,
  };
  const columns = Object.keys(row);
  t.prepare(
    `INSERT INTO grants (${columns.join(', ')}) VALUES (${columns.map((c) => `:${c}`).join(', ')})`,
  ).run(row);
  audit.append(t, {
    kind: 'grant',
    body: {
      ...{
        grantId: body.grantId,
        tool: body.tool,
        operation: body.operation,
        bot: body.bot,
        space: body.space,
      },
      ...{ subject: canonicalJson({ ...body.subject }), scope: body.scope, notAfter: body.notAfter },
      ...{
        coversTainted: body.coversTainted,
        coversDisclosure: body.coversDisclosure,
        deviceId: body.deviceId,
      },
      ...(body.mandateId === undefined ? {} : { mandateId: body.mandateId, covers: body.covers ?? [] }),
      ...{ keyId: signed.keyId },
    },
  });
  tellGrant(t, body.grantId);
}
